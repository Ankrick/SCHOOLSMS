const mongoose = require("mongoose");

// The tab is called "Staff" now; the model keeps its name so stored records and the
// /api/teachers routes don't move. `role` is the staff member's job; "" = not set yet
// (records made before roles existed).
const STAFF_ROLES = [
  "Operation assistant",
  "Executive assistant",
  "Teaching assistant",
  "Associate teacher",
  "Main teacher",
  "Senior teacher",
  "Sales assistant",
  "Sales admin",
  "Sales executive",
];
// Roles that teach a class: these can be assigned to batches and named on lesson reports.
const TEACHING_ROLES = ["Teaching assistant", "Associate teacher", "Main teacher", "Senior teacher"];

// One teaching session is 1.5 hours; a month is counted as 4 teaching weeks (the same
// convention as a batch's default 8 sessions/month at 2 a week).
const SESSION_HOURS = 1.5;
const WEEKS_PER_MONTH = 4;

const teacherSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, default: "" },
    phone: { type: String, default: "" },
    role: { type: String, enum: ["", ...STAFF_ROLES], default: "" },
    // Legacy single subject; kept in step with subjects[0] for older records and readers.
    subject: { type: String, default: "Computer Science" },
    subjects: { type: [String], default: undefined },
    // Batches this teacher takes, and how many of each batch's weekly sessions are theirs
    // (a batch can be shared). Batch ids are strings, like the student enrollments use.
    batchSessions: {
      type: [
        {
          batchId: { type: String, required: true },
          sessionsPerWeek: { type: Number, default: 0, min: 0 },
          _id: false,
        },
      ],
      default: [],
    },
    // The sum of batchSessions when any are set; typed in directly for staff with no batches.
    sessionsPerWeek: { type: Number, default: 0, min: 0 },
    monthlySalary: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ["Active", "Inactive"], default: "Active" },
    joinDate: { type: String, default: () => new Date().toISOString().split("T")[0] },
    notes: { type: String, default: "" },
  },
  { toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

// Monthly salary spread over the hours actually taught in a month. 0 when no sessions are set.
teacherSchema.virtual("batchCount").get(function () {
  return (this.batchSessions || []).length;
});

teacherSchema.virtual("hourlyRate").get(function () {
  const hours = (this.sessionsPerWeek || 0) * SESSION_HOURS * WEEKS_PER_MONTH;
  return hours > 0 ? Math.round((this.monthlySalary || 0) / hours) : 0;
});

// Records made before multi-subject only have `subject`.
teacherSchema.virtual("subjectList").get(function () {
  if (this.subjects && this.subjects.length) return this.subjects;
  return this.subject ? [this.subject] : [];
});

function syncSubject(subjects) {
  return Array.isArray(subjects) && subjects.length ? subjects[0] : undefined;
}
function totalSessions(batchSessions) {
  if (!Array.isArray(batchSessions) || !batchSessions.length) return undefined;
  return batchSessions.reduce((sum, b) => sum + (Number(b.sessionsPerWeek) || 0), 0);
}
teacherSchema.pre("save", function () {
  const first = syncSubject(this.subjects);
  if (first) this.subject = first;
  const total = totalSessions(this.batchSessions);
  if (total !== undefined) this.sessionsPerWeek = total;
});
teacherSchema.pre("findOneAndUpdate", function () {
  const update = this.getUpdate() || {};
  const target = update.$set || update;
  const first = syncSubject(target.subjects);
  if (first) target.subject = first;
  const total = totalSessions(target.batchSessions);
  if (total !== undefined) target.sessionsPerWeek = total;
});

module.exports = mongoose.model("Teacher", teacherSchema);
module.exports.STAFF_ROLES = STAFF_ROLES;
module.exports.TEACHING_ROLES = TEACHING_ROLES;
module.exports.SESSION_HOURS = SESSION_HOURS;
module.exports.WEEKS_PER_MONTH = WEEKS_PER_MONTH;
