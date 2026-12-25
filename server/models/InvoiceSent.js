const mongoose = require("mongoose");

// That an invoice was sent to the student's contact. Invoices are derived (see duesController),
// so this is kept beside them, keyed the same way a due is: student, enrollment, period start.
// A row exists only while the invoice is ticked as sent.
const invoiceSentSchema = new mongoose.Schema({
  studentId: { type: String, required: true },
  enrollmentId: { type: String, required: true },
  periodStart: { type: String, required: true },
  sentAt: { type: Date, default: Date.now },
  sentBy: { type: String, default: "" },
});

invoiceSentSchema.index({ studentId: 1, enrollmentId: 1, periodStart: 1 }, { unique: true });

module.exports = mongoose.model("InvoiceSent", invoiceSentSchema);
