const Student = require("../models/Student");
const Batch = require("../models/Batch");
const Settings = require("../models/Settings");
const PaymentHistory = require("../models/PaymentHistory");
const InvoiceSent = require("../models/InvoiceSent");
const ReminderSent = require("../models/ReminderSent");
const { readSlipPayload, withoutSlipImage } = require("../utils/slip");
const { nextReference } = require("../utils/reference");
const { enrollmentsOf, billingSubject, enrollmentIdOfPayment, materialize, studentJSON } = require("../utils/enrollments");
const {
  today,
  currentMonthKey,
  unpaidStatus,
  addMonths,
  billingAnchor,
  chargeAt,
  periodIndexesInMonth,
  periodIndexOf,
  isRemoved,
  monthRange,
  makeDue,
} = require("../utils/billing");

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

// GET /api/dues?from=YYYY-MM&to=YYYY-MM
//
// What the given months cost and what has been collected against them. Nothing is created
// here: the schedule is derived from each active student's billing anchor, and payments
// already on record are laid over it. Ask for a month years ahead and you get the forecast;
// ask for last month and you get what actually happened.
exports.getDues = async (req, res, next) => {
  try {
    const from = MONTH.test(req.query.from || "") ? req.query.from : currentMonthKey();
    const to = MONTH.test(req.query.to || "") ? req.query.to : from;
    if (to < from) return res.status(400).json({ message: "The end month is before the start month." });

    const months = monthRange(from, to);
    const range = { $gte: `${months[0]}-01`, $lte: `${months[months.length - 1]}-32` };
    const [students, batches, settings, payments, sentRows, reminderRows] = await Promise.all([
      Student.find(),
      Batch.find(),
      Settings.findOne(),
      // Payments are matched on the period they cover, not when they were made — a fee paid
      // late still belongs to its own month.
      PaymentHistory.find({ periodStart: range }).select("-slip.image"),
      InvoiceSent.find({ periodStart: range }),
      ReminderSent.find({ periodStart: range }),
    ]);

    const batchById = Object.fromEntries(batches.map((b) => [b.id, b]));
    const studentById = Object.fromEntries(students.map((s) => [s.id, s]));
    const todayStr = today();

    // The schedule: every payment each active enrollment's plan falls due in these months.
    // A student in two batches is billed for each, separately.
    const byKey = new Map();
    for (const student of students) {
      for (const enrollment of enrollmentsOf(student)) {
        const subject = billingSubject(student, enrollment);
        if (subject.status !== "Active") continue;
        if (!billingAnchor(subject)) continue;
        const batch = batchById[subject.batchId];

        for (const mk of months) {
          for (const index of periodIndexesInMonth(subject, batch, mk)) {
            // index 0 is the payment taken at registration — the slip was collected then, so
            // billing it again would be asking twice. Charging starts at the second payment.
            if (index < 1) continue;
            const due = makeDue({ student: subject, batch, settings, index });
            if (due && !isRemoved(subject, due.periodStart)) byKey.set(due.id, due);
          }
        }
      }
    }

    // What has been collected against those months. A payment still shows for a student
    // since made inactive or a batch past its exam — otherwise a month's history would
    // quietly shrink. Registration fees are skipped: they belong to a month this page does
    // not bill, and they are on the record under Payment History and Transactions.
    for (const ph of payments) {
      if (ph.kind === "registration") continue;
      const owner = studentById[ph.studentId];
      const enrollmentId = enrollmentIdOfPayment(ph, owner);
      const key = `${ph.studentId}:${enrollmentId}:${ph.periodStart}`;
      const due = byKey.get(key) || {
        ...makeDue({
          student: {
            id: ph.studentId, enrollmentId, name: owner ? owner.name : ph.studentName,
            nameBurmese: owner ? owner.nameBurmese : ph.nameBurmese,
            email: ph.studentEmail, batchId: ph.batchId, billingStartDate: ph.periodStart,
          },
          batch: batchById[ph.batchId],
          settings,
          index: 0,
        }),
        id: key,
        periodStart: ph.periodStart,
        // Installment payments carry a label and deliberately no end; older monthly rows
        // that predate stored ends are a month long.
        periodEnd: ph.periodEnd || (ph.label ? "" : addMonths(ph.periodStart, 1)),
        label: ph.label || "",
        monthKey: ph.periodStart.slice(0, 7),
        dueDate: ph.periodStart,
        periodIndex: ph.paymentCount,
        batchName: ph.batchName || "-",
      };

      byKey.set(key, {
        ...due,
        // The books win over the schedule: a fee settled at a negotiated amount is what was
        // actually charged, whatever the current fee would say.
        amount: ph.amount,
        status: "Paid",
        paidDate: ph.paidDate,
        paymentId: ph.id,
        invoiceNumber: ph.invoiceNumber || "",
        kind: ph.kind || "invoice",
        hasSlip: !!(ph.slip && ph.slip.attachedAt),
      });
    }

    const byDueId = (rows) => new Map(rows.map((r) => [`${r.studentId}:${r.enrollmentId}:${r.periodStart}`, r]));
    const sentByKey = byDueId(sentRows);
    const reminderByKey = byDueId(reminderRows);
    const dues = [...byKey.values()].map((due) => {
      const sent = sentByKey.get(due.id);
      const reminder = reminderByKey.get(due.id);
      const withSent = {
        ...due,
        sent: !!sent,
        sentAt: sent ? sent.sentAt : null,
        reminded: !!reminder,
        remindedAt: reminder ? reminder.sentAt : null,
      };
      return due.status === "Paid" ? withSent : { ...withSent, status: unpaidStatus(due.dueDate, todayStr) };
    });

    dues.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.studentName.localeCompare(b.studentName));

    const collected = dues.filter((d) => d.status === "Paid").reduce((sum, d) => sum + d.amount, 0);
    const expected = dues.reduce((sum, d) => sum + d.amount, 0);
    const unpaid = dues.filter((d) => d.status !== "Paid");

    res.json({
      from,
      to,
      dues,
      totals: {
        expected,
        collected,
        outstanding: expected - collected,
        studentsLeft: new Set(unpaid.map((d) => d.studentId)).size,
        // Three or more days late, whether merely overdue or already needing a call.
        overdue: dues.filter((d) => d.status === "Overdue" || d.status === "Call").length,
        call: dues.filter((d) => d.status === "Call").length,
      },
    });
  } catch (err) {
    next(err);
  }
};

// The student and one of their enrollments, from ids sent by the client. An older client
// that sends no enrollmentId means the student's only enrollment.
function enrollmentFor(student, enrollmentId) {
  const list = enrollmentsOf(student);
  if (enrollmentId) return list.find((e) => e.id === String(enrollmentId)) || null;
  return list.length === 1 ? list[0] : null;
}

// Every payment on record for one enrollment.
async function paymentsFor(student, enrollment) {
  const payments = await PaymentHistory.find({ studentId: student.id }).select("-slip.image");
  return payments.filter((p) => enrollmentIdOfPayment(p, student) === enrollment.id);
}

// PATCH /api/dues/pay  { studentId, enrollmentId, periodStart, paidDate, slip }
//
// Settles one period of one enrollment. There is no invoice to look up or delete — the
// period is identified by the student, the batch and the day it starts, and the amount is
// recomputed here rather than trusted from the client.
exports.payDue = async (req, res, next) => {
  try {
    const { error, paidDate, slip } = readSlipPayload(req.body);
    if (error) return res.status(400).json({ message: error });

    const { studentId, enrollmentId, periodStart } = req.body || {};
    if (typeof periodStart !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(periodStart)) {
      return res.status(400).json({ message: "Which period is being paid was not given." });
    }

    const student = await Student.findById(studentId).catch(() => null);
    if (!student) return res.status(404).json({ message: "Student not found" });
    const enrollment = enrollmentFor(student, enrollmentId);
    if (!enrollment) return res.status(400).json({ message: `Which of ${student.name}'s batches this pays for was not given.` });
    const subject = billingSubject(student, enrollment);

    const index = periodIndexOf(subject, periodStart);
    if (index < 0) {
      return res.status(400).json({ message: "That is not a billing period for this student." });
    }
    if (isRemoved(subject, periodStart)) {
      return res.status(400).json({ message: `That invoice for ${student.name} was deleted, so it cannot be paid.` });
    }
    if (index === 0) {
      return res.status(400).json({
        message: `${student.name}'s first payment was collected when they were registered, so it is not billed again.`,
      });
    }

    // Paying the same period twice would double-count the month's revenue.
    const already = (await paymentsFor(student, enrollment)).find((p) => p.periodStart === periodStart);
    if (already) {
      return res.status(409).json({ message: `${student.name} is already recorded as paid for this period.` });
    }

    const [settings, batch] = await Promise.all([
      Settings.findOne(),
      subject.batchId ? Batch.findById(subject.batchId).catch(() => null) : null,
    ]);

    // Receipts need a reference, and taking the next number keeps every document the centre
    // hands out unique.
    const reference = await nextReference();

    // The plan says what this period costs — the client's figure is never trusted.
    const charge = chargeAt(subject, batch, settings, index);

    const payment = await PaymentHistory.create({
      studentId: student.id,
      enrollmentId: enrollment.id,
      studentName: student.name,
      studentEmail: student.email || "",
      nameBurmese: student.nameBurmese || "",
      batchId: subject.batchId || "",
      batchName: batch ? batch.name : "-",
      invoiceNumber: reference,
      amount: charge.amount,
      paidDate,
      periodStart,
      periodEnd: charge.periodEnd,
      label: charge.label,
      // The period's own index, so payments stay correctly numbered however out of order
      // they are recorded. Index 0 never reaches here, so this is never the registration.
      kind: "invoice",
      paymentCount: index,
      notes: "",
      slip,
    });

    res.status(201).json({ payment: withoutSlipImage(payment) });
  } catch (err) {
    next(err);
  }
};

// Reads [{ studentId, enrollmentId, periodStart }] from the body and checks each is a real,
// invoiceable period. Returns { error } or { targets: [{ student, enrollment, periodStart }] }.
async function readCharges(body) {
  const list = Array.isArray(body && body.charges) ? body.charges : [];
  if (list.length === 0) return { error: "No invoices were given." };
  if (list.length > 500) return { error: "Too many invoices at once." };

  const ids = [...new Set(list.map((c) => String(c && c.studentId)))];
  const students = await Student.find({ _id: { $in: ids } }).catch(() => []);
  const byId = Object.fromEntries(students.map((s) => [s.id, s]));

  const targets = [];
  for (const c of list) {
    const student = byId[c && c.studentId];
    const periodStart = c && c.periodStart;
    if (!student) return { error: "One of those students no longer exists." };
    const enrollment = enrollmentFor(student, c.enrollmentId);
    if (!enrollment) return { error: `Which of ${student.name}'s batches was not given.` };
    if (typeof periodStart !== "string" || periodIndexOf(billingSubject(student, enrollment), periodStart) < 1) {
      return { error: `${student.name} has no invoice starting ${periodStart}.` };
    }
    targets.push({ student, enrollment, periodStart });
  }
  return { targets };
}

// POST /api/dues/remove  { charges: [{ studentId, enrollmentId, periodStart }] }   — owner only
//
// Deletes invoices. A paid invoice is refused: its payment and slip are the record of money
// received, and removing that belongs in Payment History, deliberately, one record at a time.
exports.removeDues = async (req, res, next) => {
  try {
    const { error, targets } = await readCharges(req.body);
    if (error) return res.status(400).json({ message: error });

    for (const t of targets) {
      const paid = (await paymentsFor(t.student, t.enrollment)).find((p) => p.periodStart === t.periodStart);
      if (paid) {
        return res.status(409).json({
          message: `${t.student.name}'s invoice is already paid, so it cannot be deleted here. Remove the payment from Payment History first if it was recorded by mistake.`,
        });
      }
    }

    const updated = await applyToStudents(targets, "remove");
    res.json({ removed: targets.length, students: updated });
  } catch (err) {
    next(err);
  }
};

// POST /api/dues/restore  { charges: [{ studentId, enrollmentId, periodStart }] }   — owner only
//
// Undoes a deletion: the period goes back on the enrollment's schedule.
exports.restoreDues = async (req, res, next) => {
  try {
    const { error, targets } = await readCharges(req.body);
    if (error) return res.status(400).json({ message: error });
    const updated = await applyToStudents(targets, "restore");
    res.json({ restored: targets.length, students: updated });
  } catch (err) {
    next(err);
  }
};

// PATCH /api/dues/sent      { charges: [{ studentId, enrollmentId, periodStart }], sent: true|false }
// PATCH /api/dues/reminder  same body
//
// Ticks invoices (or their payment reminders) as sent to the student's contact, or unticks
// them. Owner and finance.
const setTick = (Model) => async (req, res, next) => {
  try {
    const { error, targets } = await readCharges(req.body);
    if (error) return res.status(400).json({ message: error });
    const sent = req.body.sent !== false;
    const sentBy = (req.user && req.user.username) || "";
    const sentAt = new Date();

    for (const t of targets) {
      const key = { studentId: t.student.id, enrollmentId: t.enrollment.id, periodStart: t.periodStart };
      if (sent) await Model.updateOne(key, { $setOnInsert: { ...key, sentAt, sentBy } }, { upsert: true });
      else await Model.deleteOne(key);
    }
    res.json({ updated: targets.length, sent, sentAt: sent ? sentAt : null });
  } catch (err) {
    next(err);
  }
};
exports.setSent = setTick(InvoiceSent);
exports.setReminderSent = setTick(ReminderSent);

// Adds or takes the period starts off each enrollment's removedCharges, one save per student,
// and hands back the updated students so the client's copies stay current.
async function applyToStudents(targets, op) {
  const byStudent = new Map();
  for (const t of targets) {
    if (!byStudent.has(t.student.id)) byStudent.set(t.student.id, { student: t.student, changes: [] });
    byStudent.get(t.student.id).changes.push(t);
  }
  const updated = [];
  for (const { student, changes } of byStudent.values()) {
    materialize(student);
    for (const { enrollment, periodStart } of changes) {
      const e = student.enrollments.find((x) => String(x._id) === enrollment.id);
      const set = new Set(e.removedCharges || []);
      if (op === "remove") set.add(periodStart);
      else set.delete(periodStart);
      e.removedCharges = [...set];
    }
    await student.save();
    updated.push(studentJSON(student));
  }
  return updated;
}
