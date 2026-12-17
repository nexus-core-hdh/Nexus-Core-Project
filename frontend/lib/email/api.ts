import { api } from "@/lib/nexuscore-api";

// Email accounts (Communication → Email Accounts) and Scheduled Reports (Reports → Scheduled Reports).
// Every right is checked by the server; the screens only hide what the server would refuse.

export interface EmailAccount {
  id: string;
  provider: "smtp" | "gmail" | "microsoft" | "zoho";
  displayName: string;
  emailAddress: string;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUsername: string | null;
  imapHost: string | null;
  imapPort: number | null;
  imapSecure: boolean;
  status: "untested" | "active" | "error" | "reauth-required" | "disconnected";
  isDefault: boolean;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastError: string | null;
  lastErrorAt: string | null;
  lastSyncAt: string | null;
  createdAt: string;
  disconnectedAt: string | null;
  hasCredential: boolean;
  /** A trusted own certificate (fingerprint only; the certificate itself stays on the server). */
  tlsPinSha256: string | null;
  tlsPinSubject: string | null;
  tlsPinExpiresAt: string | null;
  tlsPinnedAt: string | null;
  my: { send: boolean; manage: boolean; read: boolean };
}

export interface EmailAccountList {
  accounts: EmailAccount[];
  rights: { create: boolean; admin: boolean; remove: boolean; view: boolean };
  encryptionReady: boolean;
}

export interface ServerCertificateInfo {
  subject: string; issuer: string; altNames: string | null; validFrom: string; validTo: string; sha256: string;
  selfSigned: boolean; trusted: boolean; trustError: string | null; expired: boolean; pinned: boolean; pinnedSha256: string | null;
  /** The company's other mailboxes on the same server, and whether each already trusts this certificate. */
  sameServer: { id: string; emailAddress: string; trustsThis: boolean }[];
}

export interface AccessEntry {
  id: string;
  userId: string | null;
  roleId: string | null;
  canRead: boolean;
  canSend: boolean;
  canManage: boolean;
  userName: string | null;
  userEmail: string | null;
  roleName: string | null;
}

export interface EmailAccountInput {
  displayName?: string;
  emailAddress?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUsername?: string;
  password?: string;
  imapHost?: string | null;
  imapPort?: number | null;
  imapSecure?: boolean;
}

const EA = "/email-accounts";
export const emailAccountsApi = {
  list: (includeDisconnected = false) => api.get<EmailAccountList>(`${EA}${includeDisconnected ? "?includeDisconnected=true" : ""}`),
  senders: () => api.get<{ id: string; displayName: string; emailAddress: string; isDefault: boolean; status: string }[]>(`${EA}/senders`),
  create: (body: EmailAccountInput) => api.post<EmailAccount>(EA, body),
  update: (id: string, body: EmailAccountInput) => api.patch<EmailAccount>(`${EA}/${id}`, body),
  test: (id: string) => api.post<{ ok: boolean; result: string; certificate?: boolean; account: EmailAccount }>(`${EA}/${id}/test`),
  certificate: (id: string) => api.get<ServerCertificateInfo>(`${EA}/${id}/certificate`),
  trustCertificate: (id: string, sha256: string, sameServer = false) => api.post<EmailAccount & { alsoTrusted: string[] }>(`${EA}/${id}/certificate/trust`, { sha256, sameServer }),
  untrustCertificate: (id: string) => api.delete<EmailAccount>(`${EA}/${id}/certificate/trust`),
  setDefault: (id: string) => api.post<EmailAccount>(`${EA}/${id}/default`),
  disconnect: (id: string) => api.delete(`${EA}/${id}`),
  access: (id: string) => api.get<AccessEntry[]>(`${EA}/${id}/access`),
  setAccess: (id: string, body: { userId?: string | null; roleId?: string | null; canRead: boolean; canSend: boolean; canManage: boolean }) =>
    api.put<AccessEntry[]>(`${EA}/${id}/access`, body),
  removeAccess: (id: string, accessId: string) => api.delete<AccessEntry[]>(`${EA}/${id}/access/${accessId}`),
};

export type Frequency = "once" | "daily" | "weekly" | "monthly" | "yearly";
export type ReportFormat = "pdf" | "xlsx" | "csv";

export interface ReportSchedule {
  id: string;
  name: string;
  reportModule: string;
  reportModuleLabel: string;
  reportId: string;
  reportName: string | null;
  params: Record<string, { value?: string; value2?: string }>;
  format: ReportFormat;
  frequency: Frequency;
  interval: number;
  weekdays: number[] | null;
  monthDay: number | null;
  month: number | null;
  time: string;
  timezone: string;
  startDate: string;
  endDate: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  emailAccountId: string | null;
  emailAccount: { emailAddress: string; displayName: string; connected: boolean } | null;
  subject: string;
  message: string | null;
  status: "active" | "paused" | "ended" | "disabled";
  statusReason: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: "running" | "succeeded" | "failed" | "partial" | null;
  owner: { id: string; name: string | null };
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleRun {
  id: string;
  scheduleId: string;
  scheduleName: string;
  occurrenceKey: string;
  kind: "scheduled" | "manual" | "test" | "retry";
  retryOf: string | null;
  scheduledFor: string | null;
  startedAt: string;
  finishedAt: string | null;
  stage: string;
  status: "running" | "succeeded" | "failed" | "partial";
  generationStatus: "pending" | "succeeded" | "failed";
  deliveryStatus: "pending" | "sent" | "failed" | "ambiguous" | "skipped";
  reportName: string | null;
  format: ReportFormat;
  fileName: string | null;
  fileSize: number | null;
  rowCount: number | null;
  truncated: boolean | null;
  recipients: { to: string[]; cc: string[]; bcc: string[]; accepted?: string[]; rejected?: string[] } | null;
  sentFrom: string | null;
  providerMessageId: string | null;
  attempts: number;
  errorCategory: string | null;
  errorMessage: string | null;
  skippedOccurrences: number;
  triggeredByName: string | null;
}

export interface SchedulableReport {
  module: string;
  moduleLabel: string;
  id: string;
  name: string;
  description: string | null;
  formats: ReportFormat[];
  hasPrompts: boolean;
}

export interface ReportPrompt {
  id: string;
  field: string;
  label: string;
  type: string;
  operator: string;
  operatorLabel: string;
  needsValue: boolean;
  needsSecondValue: boolean;
}

export interface ScheduleDashboard {
  schedules: { total: number; active: number; paused: number; stopped: number; failing: number };
  last30Days: { sent: number; failed: number };
  nextRun: { id: string; name: string; nextRunAt: string; timezone: string } | null;
}

export type ScheduleInput = Partial<Omit<ReportSchedule, "id" | "status" | "statusReason" | "nextRunAt" | "lastRunAt" | "lastRunStatus" | "owner" | "createdAt" | "updatedAt" | "emailAccount" | "reportName" | "reportModuleLabel">>;

const RS = "/report-schedules";
const qs = (q: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};
export const reportSchedulesApi = {
  dashboard: () => api.get<ScheduleDashboard>(`${RS}/dashboard`),
  reports: () => api.get<SchedulableReport[]>(`${RS}/reports`),
  prompts: (module: string, id: string) => api.get<ReportPrompt[]>(`${RS}/reports/${encodeURIComponent(module)}/${encodeURIComponent(id)}/prompts`),
  list: (q: { status?: string; search?: string } = {}) => api.get<ReportSchedule[]>(`${RS}${qs(q)}`),
  get: (id: string) => api.get<ReportSchedule>(`${RS}/${id}`),
  create: (body: ScheduleInput) => api.post<ReportSchedule>(RS, body),
  update: (id: string, body: ScheduleInput) => api.patch<ReportSchedule>(`${RS}/${id}`, body),
  pause: (id: string) => api.post<ReportSchedule>(`${RS}/${id}/pause`),
  resume: (id: string) => api.post<ReportSchedule>(`${RS}/${id}/resume`),
  remove: (id: string) => api.delete(`${RS}/${id}`),
  runNow: (id: string) => api.post<ScheduleRun>(`${RS}/${id}/run-now`),
  testEmail: (id: string) => api.post<ScheduleRun>(`${RS}/${id}/test-email`),
  runs: (q: { scheduleId?: string; status?: string; page?: number; pageSize?: number } = {}) =>
    api.get<{ rows: ScheduleRun[]; total: number; page: number; pageSize: number; pageCount: number }>(`${RS}/runs${qs(q)}`),
  retry: (runId: string, confirmAmbiguous = false) => api.post<ScheduleRun>(`${RS}/runs/${runId}/retry`, { confirmAmbiguous }),
};

export interface CommunicationAccess {
  ready: boolean;
  schedules: { view: boolean; create: boolean; update: boolean; delete: boolean; run: boolean };
  emailAccounts: { view: boolean; create: boolean; admin: boolean; remove: boolean };
}
export const communicationAccessApi = { get: () => api.get<CommunicationAccess>(`${RS}/access`) };
