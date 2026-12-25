const mongoose = require("mongoose");

// That a payment reminder for an invoice was sent to the student's contact. Kept the same way
// as InvoiceSent, and separately from it, because either can be ticked without the other.
// A row exists only while the reminder is ticked as sent.
const reminderSentSchema = new mongoose.Schema({
  studentId: { type: String, required: true },
  enrollmentId: { type: String, required: true },
  periodStart: { type: String, required: true },
  sentAt: { type: Date, default: Date.now },
  sentBy: { type: String, default: "" },
});

reminderSentSchema.index({ studentId: 1, enrollmentId: 1, periodStart: 1 }, { unique: true });

module.exports = mongoose.model("ReminderSent", reminderSentSchema);
