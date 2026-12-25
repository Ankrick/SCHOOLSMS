import axios from "axios";

// In dev, requests hit the Vite proxy (see vite.config.js) so "/api" is enough.
// In production the frontend and backend are usually on different hosts,
// so set VITE_API_URL to the deployed backend's full API URL (e.g. https://api.example.com/api).
const api = axios.create({ baseURL: import.meta.env.VITE_API_URL || "/api", timeout: 20000 });

const TOKEN_KEY = "titan_sms_token";
const ROLE_KEY = "titan_sms_role";
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const getRole = () => localStorage.getItem(ROLE_KEY);
const setSession = (token, role) => {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(ROLE_KEY, role);
};
const clearToken = () => {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(ROLE_KEY);
};

api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => res,
  (error) => {
    if (error.response?.status === 401 && error.config.url !== "/auth/login") {
      clearToken();
      window.dispatchEvent(new Event("auth:logout"));
    }
    return Promise.reject(error);
  }
);

const handle = (res) => res.data;
const err = (e) => {
  if (e.response) throw new Error(e.response.data?.message || e.message);
  if (e.code === "ECONNABORTED") throw new Error("Request timed out. Check your internet connection and try again.");
  throw new Error("Could not reach the server. Check your internet connection, or the server may be temporarily unavailable.");
};

// Auth
export const login = (username, password) =>
  api.post("/auth/login", { username, password }).then(handle).then(({ token, role }) => setSession(token, role)).catch(err);
export const logout = () => {
  clearToken();
  window.dispatchEvent(new Event("auth:logout"));
};

// Students
export const getStudents = () => api.get("/students").then(handle).catch(err);
export const createStudent = (data) => api.post("/students", data).then(handle).catch(err);
// Both return { student, payments } — payments are the first-payment receipts of any batch added.
export const updateStudent = (id, data) => api.put(`/students/${id}`, data).then(handle).catch(err);
// Puts right a registration just entered; `data.paymentIds` are the receipts being corrected.
export const correctRegistration = (id, data) => api.put(`/students/${id}/registration`, data).then(handle).catch(err);
export const deleteStudent = (id) => api.delete(`/students/${id}`).then(handle).catch(err);
export const addStrike = (id) => api.patch(`/students/${id}/strikes/add`).then(handle).catch(err);
export const removeStrike = (id) =>
  api.patch(`/students/${id}/strikes/remove`).then(handle).catch(err);
// Owner and operator. [{ month: "2026-10", students: [...] }], newest month first. Only the
// owner's response carries money (monthlyFee or installments on each student).
export const getNewStudentsPerMonth = () => api.get("/students/new-per-month").then(handle).catch(err);

// Teachers
export const getTeachers = () => api.get("/teachers").then(handle).catch(err);
export const createTeacher = (data) => api.post("/teachers", data).then(handle).catch(err);
export const updateTeacher = (id, data) => api.put(`/teachers/${id}`, data).then(handle).catch(err);
export const deleteTeacher = (id) => api.delete(`/teachers/${id}`).then(handle).catch(err);

// Batches
export const getBatches = () => api.get("/batches").then(handle).catch(err);
export const createBatch = (data) => api.post("/batches", data).then(handle).catch(err);
export const updateBatch = (id, data) => api.put(`/batches/${id}`, data).then(handle).catch(err);
export const deleteBatch = (id) => api.delete(`/batches/${id}`).then(handle).catch(err);

// Dues — what each month costs and what has been collected against it. Derived from the
// students' billing schedules, so there is nothing to generate: ask for any month, including
// ones still ahead, and the answer is already there.
export const getDues = (from, to) =>
  api.get("/dues", { params: { from, to } }).then(handle).catch(err);
// `payment` is { studentId, periodStart, paidDate, slip } — the period being settled plus
// the KBZPay receipt the server refuses to record money without. The slip image makes this
// request far heavier than the rest, so it gets a longer leash than the shared 20s timeout.
export const payDue = (payment) =>
  api.patch("/dues/pay", payment, { timeout: 60000 }).then(handle).catch(err);
// Owner only. `charges` is [{ studentId, periodStart }]; both return the updated students.
export const removeDues = (charges) => api.post("/dues/remove", { charges }).then(handle).catch(err);
export const restoreDues = (charges) => api.post("/dues/restore", { charges }).then(handle).catch(err);
// Ticks invoices as sent to the student's contact (sent: false unticks them).
export const setDuesSent = (charges, sent) => api.patch("/dues/sent", { charges, sent }).then(handle).catch(err);
// The same for their payment reminders.
export const setDuesReminded = (charges, sent) => api.patch("/dues/reminder", { charges, sent }).then(handle).catch(err);

// Leads
export const getLeads = () => api.get("/leads").then(handle).catch(err);
export const createLead = (data) => api.post("/leads", data).then(handle).catch(err);
export const updateLead = (id, data) => api.put(`/leads/${id}`, data).then(handle).catch(err);
export const deleteLead = (id) => api.delete(`/leads/${id}`).then(handle).catch(err);
export const convertLeadToStudent = (id) =>
  api.post(`/leads/${id}/convert`).then(handle).catch(err);

// Settings
export const getSettings = () => api.get("/settings").then(handle).catch(err);
export const updateSettings = (data) => api.put("/settings", data).then(handle).catch(err);

// Payment History
// The list deliberately comes back without slip images; fetch one when it is opened.
export const getPaymentHistory = () => api.get("/payment-history").then(handle).catch(err);
export const getPaymentSlip = (id) => api.get(`/payment-history/${id}/slip`).then(handle).catch(err);
export const updatePaymentHistory = (id, data) => api.patch(`/payment-history/${id}`, data).then(handle).catch(err);
export const deletePaymentHistory = (id) => api.delete(`/payment-history/${id}`).then(handle).catch(err);

// Data management
export const resetData = () => api.delete("/data/reset").then(handle).catch(err);
export const importData = (data) => api.post("/data/import", data).then(handle).catch(err);

// Lesson reports (RRD) — owner and student admins.
// Each class with its RRD Google Sheet link ("" when none yet).
export const getRrdSheets = () => api.get("/rrd/sheets").then(handle).catch(err);
// Sets, changes or (with "") removes a class's RRD sheet link.
export const saveRrdSheet = (batchId, sheetUrl) => api.put(`/rrd/sheets/${batchId}`, { sheetUrl }).then(handle).catch(err);
// Whether reports can run yet (and, for the owner, what is missing).
export const getRrdSetup = () => api.get("/rrd/setup").then(handle).catch(err);
// The new-report form's choices: classes (with whether their sheet is linked) and teachers.
export const getRrdOptions = () => api.get("/rrd/options").then(handle).catch(err);
export const getRrdReports = (params) => api.get("/rrd/reports", { params }).then(handle).catch(err);
export const getRrdReport = (id) => api.get(`/rrd/reports/${id}`).then(handle).catch(err);
// { batchId, classDate, teacherName, fileName, size, mime } — then upload the file in pieces.
export const createRrdReport = (data) => api.post("/rrd/reports", data).then(handle).catch(err);
export const getRrdUploadOffset = (id) => api.get(`/rrd/reports/${id}/upload`).then(handle).catch(err);
// One piece of the recording, sent same-origin as raw bytes (no preflight); long timeout.
export const putRrdUploadPiece = (id, part, offset, blob) =>
  api.put(`/rrd/reports/${id}/upload`, blob, { params: { part, offset }, timeout: 120000, headers: { "Content-Type": "application/octet-stream" } }).then(handle).catch(err);
export const replaceRrdRecording = (id, data) => api.post(`/rrd/reports/${id}/replace`, data, { timeout: 60000 }).then(handle).catch(err);
export const saveRrdServiceAccount = (json) => api.put("/rrd/service-account", { json }, { timeout: 45000 }).then(handle).catch(err);
export const deleteRrdServiceAccount = () => api.delete("/rrd/service-account").then(handle).catch(err);
export const getRrdMyKey = () => api.get("/rrd/my-key").then(handle).catch(err);
export const saveRrdMyKey = (data) => api.put("/rrd/my-key", data, { timeout: 45000 }).then(handle).catch(err);
export const deleteRrdMyKey = () => api.delete("/rrd/my-key").then(handle).catch(err);
export const restartRrdUpload = (id) => api.post(`/rrd/reports/${id}/reupload`).then(handle).catch(err);
export const retryRrdReport = (id) => api.post(`/rrd/reports/${id}/retry`).then(handle).catch(err);
export const deleteRrdReport = (id) => api.delete(`/rrd/reports/${id}`).then(handle).catch(err);
export const flagRrdReport = (id, note) => api.post(`/rrd/reports/${id}/flags`, { note }).then(handle).catch(err);
export const getRrdManagers = () => api.get("/rrd/managers").then(handle).catch(err);
export const saveRrdManagers = (managers) => api.put("/rrd/managers", { managers }).then(handle).catch(err);
export const undoRrdReport = (id) => api.post(`/rrd/reports/${id}/undo`, {}, { timeout: 60000 }).then(handle).catch(err);
export const confirmRrdReport = (id) => api.post(`/rrd/reports/${id}/confirm`, {}, { timeout: 60000 }).then(handle).catch(err);
// The transcript as a Blob, fetched with the login token and saved by the page.
export const downloadRrdTranscript = (id) =>
  api.get(`/rrd/reports/${id}/transcript`, { responseType: "blob", timeout: 60000 }).then(handle).catch(err);
