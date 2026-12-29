import { asSessionExpiredError, isSessionEndedResponse } from './session-expiry';

const BASE = process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1';

async function request<T = any>(path: string, init?: RequestInit): Promise<T> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('auth_token') : null;
  const res = await fetch(`${BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
    // Every response from this API is dynamic, per-user data with no Cache-Control header of its
    // own (confirmed live — Express's default `etag` middleware adds an ETag but nothing tells
    // the browser the response is non-cacheable). Without this, the browser's default fetch
    // caching can serve a stale GET response — e.g. re-fetching a record's BOM right after
    // saving a new line and getting back the pre-save body — exactly the "save works, DB is
    // correct, but reopening shows stale data" class of bug. GETs must always hit the network.
    cache: 'no-store',
    ...init,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'Request failed' }));
    const error = new Error(err.message || 'Request failed');
    (error as any).status = res.status;
    // The sign-in token was rejected (expired / invalid / missing): say so, and let the app offer sign-in.
    if (isSessionEndedResponse(res.status, err.message)) throw asSessionExpiredError(error);
    // API not reachable through the proxy (e.g. 503 BACKEND_UNAVAILABLE while it restarts) — same
    // flag lib/api.ts sets, so callers can tell "try again" apart from a real API error.
    if ([502, 503, 504].includes(res.status)) (error as any).isNetworkError = true;
    throw error;
  }

  const json = await res.json();
  // Unwrap NexusCore's global response envelope { success, data, message }
  if (json && typeof json === 'object' && 'success' in json && 'data' in json) {
    return json.data as T;
  }
  return json as T;
}

export const api = {
  get: <T = any>(path: string) => request<T>(path),
  post: <T = any>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: JSON.stringify(body) }),
  patch: <T = any>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }),
  put: <T = any>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),
  delete: <T = any>(path: string) => request<T>(path, { method: 'DELETE' }),
};

// ── Server-side paging for legacy ERP lists (backend: legacy-erp/list-paging.util.ts) ──────────
// With a PageRequest the endpoint returns a PagedResponse (search/filters/sort applied in the
// database before paging); without one it returns the previous plain array (typeahead pickers).
export interface PageRequest {
  page: number;
  pageSize: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
}
export interface PagedResponse<T = any> {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  sortBy: string;
  sortDir: 'asc' | 'desc';
}
/**
 * Every row of a paged list, fetched 500 at a time — for dropdown option lists and client-side
 * aggregates that genuinely need the complete set (the unpaged response is capped at 50-200 rows).
 * Stops at `maxRows` as a safety net; very large sets belong in a server-side search/aggregate.
 */
export async function fetchAllPages<T = any>(fetchPage: (req: PageRequest) => Promise<any>, maxRows = 20000): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; ; page++) {
    const r = await fetchPage({ page, pageSize: 500 });
    const rows: T[] = Array.isArray(r?.rows) ? r.rows : [];
    out.push(...rows);
    if (!rows.length || out.length >= Number(r?.total ?? 0) || out.length >= maxRows) break;
  }
  return out;
}

/** "?from=…&to=…" for the accounting reads (only the dates given). */
export function dateQuery(q: { from?: string; to?: string }): string {
  const s = new URLSearchParams();
  if (q.from) s.set("from", q.from);
  if (q.to) s.set("to", q.to);
  const t = s.toString();
  return t ? `?${t}` : "";
}

export function withPaging(path: string, p?: PageRequest): string {
  if (!p) return path;
  const qs = new URLSearchParams({ page: String(p.page), pageSize: String(p.pageSize) });
  if (p.sortBy) qs.set('sortBy', p.sortBy);
  if (p.sortDir) qs.set('sortDir', p.sortDir);
  return `${path}${path.includes('?') ? '&' : '?'}${qs}`;
}

// Auth helpers for the login page
export const nexuscoreAuth = {
  login: (credentials: { email: string; password: string; [key: string]: any }) =>
    api.post<{
      user: { id: string; email: string; companyId: string; mustChangePassword?: boolean; [key: string]: any };
      accessToken: string;
      refreshToken: string;
    }>('/auth/login', credentials),

  changePassword: (payload: { newPassword: string }) =>
    api.post('/auth/change-password', payload),
};

// Custom Entity Pages (backed by NexusCore /api/v1/entities/pages)
export const customEntityPageApi = {
  getCustomEntityPages: (companyId?: string | number, branchId?: string | number) => {
    const params = new URLSearchParams();
    if (companyId) params.append('companyId', String(companyId));
    if (branchId) params.append('branchId', String(branchId));
    const qs = params.toString();
    return api.get(`/entities/pages${qs ? `?${qs}` : ''}`);
  },

  getCustomEntityPageBySlug: (slug: string) => api.get(`/entities/pages/slug/${slug}`),

  createCustomEntityPage: (dto: any) => api.post('/entities/pages', dto),
  updateCustomEntityPage: (id: string, dto: any) => api.patch(`/entities/pages/${id}`, dto),
  deleteCustomEntityPage: (id: string) => api.delete(`/entities/pages/${id}`),
};

// Entities helpers (custom fields engine, /api/v1/entities)
const entities = (path: string, q?: Record<string, string>) => {
  const qs = q ? '?' + new URLSearchParams(q).toString() : '';
  return `/entities${path}${qs}`;
};

export const entitiesApi = {
  getCustomFields: (entity: string) => api.get(entities('/custom-fields', { entity })),
  // Administration > User Defined Fields — every field (active or not) with its value count, and the
  // definition writes (settings:create/update/delete; scope/immutability/delete-safety enforced
  // server-side by custom-fields.service.ts).
  listCustomFieldsAdmin: (entity?: string) => api.get(entities('/custom-fields', entity ? { entity, admin: '1' } : { admin: '1' })),
  createCustomField: (d: any) => api.post(entities('/custom-fields'), d),
  updateCustomField: (id: string, d: any) => api.patch(entities(`/custom-fields/${id}`), d),
  reorderCustomFields: (entity: string, ids: string[]) => api.post(entities('/custom-fields/reorder'), { entity, ids }),
  deleteCustomField: (id: string) => api.delete(entities(`/custom-fields/${id}`)),
  getCustomFieldValues: (entity: string, entityId: string) => api.get(entities('/custom-field-values', { entity, entityId })),
  upsertCustomFieldValues: (entity: string, entityId: string, values: any[]) =>
    api.put(entities('/custom-field-values'), { entity, entityId, values }),
  // What the UDF runtime renders: screen entities and logical grids (with their usages).
  getCustomFieldTargets: () => api.get(entities('/custom-field-targets')),
  // Grid-level values (custom-field-grids.ts): every live row of one document in one call; rows =
  // [{ rowId, values: [{ customFieldId, value }] }]. Parent reach, row ownership, the owning
  // module's update permission and validation are all enforced server-side.
  getGridCustomFieldValues: (grid: string, parentId: string) => api.get(entities('/custom-field-values/grid', { grid, parentId })),
  upsertGridCustomFieldValues: (grid: string, parentId: string, rows: any[]) =>
    api.put(entities('/custom-field-values/grid'), { grid, parentId, rows }),
};

// PLM helpers
const plm = (path: string, q?: Record<string, string>) => {
  const qs = q ? '?' + new URLSearchParams(q).toString() : '';
  return `/plm${path}${qs}`;
};

export const plmApi = {
  // Definitions
  sampleTypes: { list: () => api.get(plm('/style-sample-types')), create: (d: any) => api.post(plm('/style-sample-types'), d), update: (id: string, d: any) => api.put(plm(`/style-sample-types/${id}`), d), delete: (id: string) => api.delete(plm(`/style-sample-types/${id}`)) },
  designDetailTypes: { list: () => api.get(plm('/design-detail-types')), create: (d: any) => api.post(plm('/design-detail-types'), d), update: (id: string, d: any) => api.put(plm(`/design-detail-types/${id}`), d), delete: (id: string) => api.delete(plm(`/design-detail-types/${id}`)) },
  measurementDefs: { list: () => api.get(plm('/measurement-definitions')), create: (d: any) => api.post(plm('/measurement-definitions'), d), update: (id: string, d: any) => api.put(plm(`/measurement-definitions/${id}`), d), delete: (id: string) => api.delete(plm(`/measurement-definitions/${id}`)) },
  departments: { list: (q?: any) => api.get(plm('/department-cards', q)), create: (d: any) => api.post(plm('/department-cards'), d), get: (id: string) => api.get(plm(`/department-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/department-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/department-cards/${id}`)), employees: (id: string) => api.get(plm(`/department-cards/${id}/employees`)) },
  processCards: { list: (q?: any) => api.get(plm('/process-cards', q)), create: (d: any) => api.post(plm('/process-cards'), d), get: (id: string) => api.get(plm(`/process-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/process-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/process-cards/${id}`)) },
  employees: { list: (q?: any) => api.get(plm('/employee-cards', q)), create: (d: any) => api.post(plm('/employee-cards'), d), get: (id: string) => api.get(plm(`/employee-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/employee-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/employee-cards/${id}`)),
    /** Login User picker (Task Center): the company's logins, each with the employee it is linked to. Needs plm:update. */
    loginUsers: () => api.get<{ id: string; name: string; email: string; employee: { id: string; name: string; employeeNumber: string } | null }[]>(plm('/employee-cards/login-users')) },
  resources: { list: (q?: any) => api.get(plm('/resource-cards', q)), create: (d: any) => api.post(plm('/resource-cards'), d), get: (id: string) => api.get(plm(`/resource-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/resource-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/resource-cards/${id}`)) },
  activityTypes: { list: (q?: any) => api.get(plm('/activity-type-cards', q)), create: (d: any) => api.post(plm('/activity-type-cards'), d), get: (id: string) => api.get(plm(`/activity-type-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/activity-type-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/activity-type-cards/${id}`)) },
  colors: { list: (q?: any) => api.get(plm('/color-cards', q)), create: (d: any) => api.post(plm('/color-cards'), d), get: (id: string) => api.get(plm(`/color-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/color-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/color-cards/${id}`)) },
  brands: { list: (q?: any) => api.get(plm('/brand-cards', q)), create: (d: any) => api.post(plm('/brand-cards'), d), get: (id: string) => api.get(plm(`/brand-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/brand-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/brand-cards/${id}`)) },
  seasons: { list: (q?: any) => api.get(plm('/season-cards', q)), create: (d: any) => api.post(plm('/season-cards'), d), get: (id: string) => api.get(plm(`/season-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/season-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/season-cards/${id}`)) },
  genders: { list: (q?: any) => api.get(plm('/gender-cards', q)), create: (d: any) => api.post(plm('/gender-cards'), d), get: (id: string) => api.get(plm(`/gender-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/gender-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/gender-cards/${id}`)) },
  sizes: { list: (q?: any) => api.get(plm('/size-cards', q)), create: (d: any) => api.post(plm('/size-cards'), d), get: (id: string) => api.get(plm(`/size-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/size-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/size-cards/${id}`)) },
  companyCards: { list: () => api.get(plm('/company-cards')), create: (d: any) => api.post(plm('/company-cards'), d), get: (id: string) => api.get(plm(`/company-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/company-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/company-cards/${id}`)) },
  sampleTaskTypes: { list: (q?: any) => api.get(plm('/sample-task-types', q)), create: (d: any) => api.post(plm('/sample-task-types'), d), get: (id: string) => api.get(plm(`/sample-task-types/${id}`)), update: (id: string, d: any) => api.put(plm(`/sample-task-types/${id}`), d), delete: (id: string) => api.delete(plm(`/sample-task-types/${id}`)) },
  routeCards: {
    list: (q?: any) => api.get(plm('/route-cards', q)), create: (d: any) => api.post(plm('/route-cards'), d), get: (id: string) => api.get(plm(`/route-cards/${id}`)), update: (id: string, d: any) => api.put(plm(`/route-cards/${id}`), d), delete: (id: string) => api.delete(plm(`/route-cards/${id}`)),
    addLine: (id: string, d: any) => api.post(plm(`/route-cards/${id}/lines`), d), updateLine: (id: string, lineId: string, d: any) => api.put(plm(`/route-cards/${id}/lines/${lineId}`), d), deleteLine: (id: string, lineId: string) => api.delete(plm(`/route-cards/${id}/lines/${lineId}`)),
  },
  studyTemplates: { list: (q?: any) => api.get(plm('/study-templates', q)), create: (d: any) => api.post(plm('/study-templates'), d), get: (id: string) => api.get(plm(`/study-templates/${id}`)), update: (id: string, d: any) => api.put(plm(`/study-templates/${id}`), d), delete: (id: string) => api.delete(plm(`/study-templates/${id}`)), upsertLines: (id: string, lines: any[]) => api.put(plm(`/study-templates/${id}/lines`), lines), deleteLine: (id: string, lineId: string) => api.delete(plm(`/study-templates/${id}/lines/${lineId}`)) },
  templates: {
    list: (q?: any) => api.get(plm('/templates', q)), create: (d: any) => api.post(plm('/templates'), d), get: (id: string) => api.get(plm(`/templates/${id}`)), update: (id: string, d: any) => api.put(plm(`/templates/${id}`), d), delete: (id: string) => api.delete(plm(`/templates/${id}`)), duplicate: (id: string) => api.post(plm(`/templates/${id}/duplicate`)),
    upsertLines: (id: string, lines: any[]) => api.put(plm(`/templates/${id}/lines`), lines), deleteLine: (id: string, lineId: string) => api.delete(plm(`/templates/${id}/lines/${lineId}`)),
    // Whether this database can keep a Process on a detail line (staged migration on the backend).
    lineProcessStatus: (): Promise<{ available: boolean }> => api.get(plm(`/templates/line-process-status`)),
    /** Whether template lines / flow tasks can keep a Resource Card (staged migration 20261202000000_plm_resource_card_link). */
    resourceLinkStatus: (): Promise<{ available: boolean }> => api.get(plm(`/templates/resource-link-status`)),
  },
  costingSheets: {
    list: (q?: any) => api.get(plm('/costing-sheets', q)),
    create: (d: any) => api.post(plm('/costing-sheets'), d),
    get: (id: string) => api.get(plm(`/costing-sheets/${id}`)),
    update: (id: string, d: any) => api.put(plm(`/costing-sheets/${id}`), d),
    delete: (id: string) => api.delete(plm(`/costing-sheets/${id}`)),
    upsertRawMaterialLines: (id: string, lines: any[]) => api.put(plm(`/costing-sheets/${id}/raw-material-lines`), lines),
    upsertLaborLines: (id: string, lines: any[]) => api.put(plm(`/costing-sheets/${id}/labor-lines`), lines),
    upsertOtherLines: (id: string, lines: any[]) => api.put(plm(`/costing-sheets/${id}/other-lines`), lines),
    getProfitBreakdown: (id: string) => api.get(plm(`/costing-sheets/${id}/profit-breakdown`)),
    // Lock / Unlock (costing:lock / costing:unlock); a locked sheet refuses every change.
    lockPermissions: (): Promise<{ canLock: boolean; canUnlock: boolean }> => api.get(plm('/costing-sheets/lock-permissions')) as any,
    // Picker (Work Order → Initial Cost): own-branch sheets by ?search=, or one company sheet by ?id=.
    // The response interceptor turns the service's { data, total } into the envelope's data (the
    // rows array) and request() unwraps it — so the rows arrive as a plain array; normalized here.
    lookup: async (q: { search?: string; id?: string; take?: number }): Promise<CostingSheetOption[]> => {
      const r: any = await api.get(plm('/costing-sheets/lookup', Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]))));
      return Array.isArray(r) ? r : Array.isArray(r?.data) ? r.data : [];
    },
    lock: (id: string) => api.post(plm(`/costing-sheets/${id}/lock`), {}),
    unlock: (id: string) => api.post(plm(`/costing-sheets/${id}/unlock`), {}),
  },
  // Cards
  moodBoards: { list: (q?: any) => api.get(plm('/mood-boards', q)), create: (d: any) => api.post(plm('/mood-boards'), d), get: (id: string) => api.get(plm(`/mood-boards/${id}`)), update: (id: string, d: any) => api.put(plm(`/mood-boards/${id}`), d), delete: (id: string) => api.delete(plm(`/mood-boards/${id}`)), addImages: (id: string, images: string[]) => api.post(plm(`/mood-boards/${id}/images`), { images }) },
  /** Style / Sample Card → Customer: the company's eligible Current Accounts (Customer / Customer + Supplier, in use). */
  customerAccounts: (search?: string) => api.get(plm('/customer-accounts', search ? { search } : undefined)),
  styleCards: {
    // Sample Card Master screen — Code preview, same convention as legacyErpApi.yarnCards'
    // previewNextCode().
    previewNextCode: () => api.get(plm('/style-cards/next-code')),
    list: (q?: any) => api.get(plm('/style-cards', q)),
    create: (d: any) => api.post(plm('/style-cards'), d),
    get: (id: string) => api.get(plm(`/style-cards/${id}`)),
    update: (id: string, d: any) => api.put(plm(`/style-cards/${id}`), d),
    delete: (id: string) => api.delete(plm(`/style-cards/${id}`)),
    changeStatus: (id: string, d: any) => api.patch(plm(`/style-cards/${id}/status`), d),
    updateStatus: (id: string, status: string) => api.patch(plm(`/style-cards/${id}/status`), { status }),
    addDetail: (id: string, d: any) => api.post(plm(`/style-cards/${id}/details`), d),
    getDetails: (id: string) => api.get(plm(`/style-cards/${id}/details`)),
    upsertDetails: (id: string, details: any[]) => api.put(plm(`/style-cards/${id}/details`), details),
    getSamples: (id: string) => api.get(plm(`/style-cards/${id}/samples`)),
    getProducts: (id: string) => api.get(plm(`/style-cards/${id}/products`)),
    getOrders: (id: string) => api.get(plm(`/style-cards/${id}/orders`)),
    getCostingSheets: (id: string) => api.get(plm(`/style-cards/${id}/costing-sheets`)),
    issueCostingSheet: (id: string, d?: any) => api.post(plm(`/style-cards/${id}/issue-costing-sheet`), d || {}),
    duplicate: (id: string) => api.post(plm(`/style-cards/${id}/duplicate`)),
  },
  styleBom: {
    get: (styleCardId: string) => api.get(plm(`/style-cards/${styleCardId}/bom-lines`)),
    upsertLines: (styleCardId: string, lines: any[]) => api.put(plm(`/style-cards/${styleCardId}/bom-lines`), lines),
  },
  styleWashCare: {
    get: (styleCardId: string) => api.get(plm(`/style-cards/${styleCardId}/wash-care`)),
    upsert: (styleCardId: string, data: any) => api.put(plm(`/style-cards/${styleCardId}/wash-care`), data),
  },
  styleExpenses: {
    get: (styleCardId: string) => api.get(plm(`/style-cards/${styleCardId}/expense-lines`)),
    upsertLines: (styleCardId: string, lines: any[]) => api.put(plm(`/style-cards/${styleCardId}/expense-lines`), lines),
  },
  // Sample Card's own independent BOM/Wash & Care — exact mirror of styleBom/styleWashCare
  // above, own SampleBomLine/SampleWashCare tables, never linked to any Style Card.
  sampleBom: {
    get: (sampleCardId: string) => api.get(plm(`/sample-cards/${sampleCardId}/bom-lines`)),
    upsertLines: (sampleCardId: string, lines: any[]) => api.put(plm(`/sample-cards/${sampleCardId}/bom-lines`), lines),
  },
  sampleWashCare: {
    get: (sampleCardId: string) => api.get(plm(`/sample-cards/${sampleCardId}/wash-care`)),
    upsert: (sampleCardId: string, data: any) => api.put(plm(`/sample-cards/${sampleCardId}/wash-care`), data),
  },
  sampleCards: {
    list: (q?: any) => api.get(plm('/sample-cards', q)),
    create: (d: any) => api.post(plm('/sample-cards'), d),
    get: (id: string) => api.get(plm(`/sample-cards/${id}`)),
    update: (id: string, d: any) => api.put(plm(`/sample-cards/${id}`), d),
    delete: (id: string) => api.delete(plm(`/sample-cards/${id}`)),
    changeStatus: (id: string, d: any) => api.patch(plm(`/sample-cards/${id}/status`), d),
    updateStatus: (id: string, status: string, notes?: string) => api.patch(plm(`/sample-cards/${id}/status`), { status, notes }),
    getHistory: (id: string) => api.get(plm(`/sample-cards/${id}/history`)),
    duplicate: (id: string) => api.post(plm(`/sample-cards/${id}/duplicate`)),
    // Creates a NEW, independent StyleCard from this Sample Card (own id/code, own copied child
    // rows) — never links back to or modifies this Sample Card. See plm-cards.service.ts's
    // createStyleCardFromSample() for the exact field mapping.
    createStyleCard: (id: string) => api.post(plm(`/sample-cards/${id}/create-style-card`)),
    getDetails: (id: string) => api.get(plm(`/sample-cards/${id}/details`)),
    upsertDetails: (id: string, details: any[]) => api.put(plm(`/sample-cards/${id}/details`), details),
    getOrders: (id: string) => api.get(plm(`/sample-cards/${id}/orders`)),
    getCostingSheets: (id: string) => api.get(plm(`/sample-cards/${id}/costing-sheets`)),
    issueCostingSheet: (id: string, d?: any) => api.post(plm(`/sample-cards/${id}/issue-costing-sheet`), d || {}),
  },
  // Sample Card → Start Sampling Flow (nexuscore-backend sample-flow.controller.ts). Picker + template reads
  // write nothing; `create` (Confirm / Revise) is idempotent by requestKey.
  sampleFlows: {
    forCard: (cardId: string) => api.get(plm(`/sample-cards/${cardId}/flow`)),
    templates: (cardId: string, search?: string) => api.get(plm(`/sample-cards/${cardId}/flow-templates`, search ? { search } : undefined)),
    template: (cardId: string, templateId: string) => api.get(plm(`/sample-cards/${cardId}/flow-templates/${templateId}`)),
    create: (cardId: string, d: any) => api.post(plm(`/sample-cards/${cardId}/flow`), d),
    /** mode: what happens to the current step — complete it (default), keep it running ("continue"), or cancel it. */
    nextStep: (flowId: string, today?: string, mode?: "complete" | "continue" | "cancel") => api.post(plm(`/sample-flows/${flowId}/next-step`), mode ? { today, mode } : { today }),
    completeTask: (flowId: string, taskId: string, today?: string) => api.post(plm(`/sample-flows/${flowId}/tasks/${taskId}/complete`), { today }),
    cancelTask: (flowId: string, taskId: string, today?: string) => api.post(plm(`/sample-flows/${flowId}/tasks/${taskId}/cancel`), { today }),
    deleteTask: (flowId: string, taskId: string) => api.delete(plm(`/sample-flows/${flowId}/tasks/${taskId}`)),
    setTaskStart: (flowId: string, taskId: string, start: string) => api.put(plm(`/sample-flows/${flowId}/tasks/${taskId}/start`), { start }),
    previousStep: (flowId: string) => api.post(plm(`/sample-flows/${flowId}/previous-step`), {}),
    cancel: (flowId: string) => api.post(plm(`/sample-flows/${flowId}/cancel`), {}),
    requestTask: (flowId: string, taskId: string) => api.post(plm(`/sample-flows/${flowId}/tasks/${taskId}/request`), {}),
  },
  swatchCards: {
    list: (q?: any) => api.get(plm('/swatch-cards', q)),
    create: (d: any) => api.post(plm('/swatch-cards'), d),
    get: (id: string) => api.get(plm(`/swatch-cards/${id}`)),
    update: (id: string, d: any) => api.put(plm(`/swatch-cards/${id}`), d),
    delete: (id: string) => api.delete(plm(`/swatch-cards/${id}`)),
    linkProduct: (id: string, productCardId: string, isPrimary?: boolean) => api.post(plm(`/swatch-cards/${id}/link-product`), { productCardId, isPrimary }),
  },
  productCards: {
    list: (q?: any) => api.get(plm('/product-cards', q)),
    create: (d: any) => api.post(plm('/product-cards'), d),
    get: (id: string) => api.get(plm(`/product-cards/${id}`)),
    update: (id: string, d: any) => api.put(plm(`/product-cards/${id}`), d),
    delete: (id: string) => api.delete(plm(`/product-cards/${id}`)),
    changeStatus: (id: string, d: any) => api.patch(plm(`/product-cards/${id}/status`), d),
    updateStatus: (id: string, status: string) => api.patch(plm(`/product-cards/${id}/status`), { status }),
    getMeasurements: (id: string) => api.get(plm(`/product-cards/${id}/measurements`)),
    addMeasurement: (id: string, d: any) => api.post(plm(`/product-cards/${id}/measurements`), d),
    upsertMeasurements: (id: string, data: any[]) => api.put(plm(`/product-cards/${id}/measurements`), data),
    getSwatches: (id: string) => api.get(plm(`/product-cards/${id}/swatches`)),
    addSwatch: (id: string, d: any) => api.post(plm(`/product-cards/${id}/swatches`), d),
    removeSwatch: (id: string, swatchId: string) => api.delete(plm(`/product-cards/${id}/swatches/${swatchId}`)),
    getSamples: (id: string) => api.get(plm(`/product-cards/${id}/samples`)),
    duplicate: (id: string, createdBy?: string) => api.post(plm(`/product-cards/${id}/duplicate`), { createdBy }),
  },
  // Operations
  orders: {
    list: (q?: any) => api.get(plm('/orders', q)),
    create: (d: any) => api.post(plm('/orders'), d),
    get: (id: string) => api.get(plm(`/orders/${id}`)),
    update: (id: string, d: any) => api.put(plm(`/orders/${id}`), d),
    delete: (id: string) => api.delete(plm(`/orders/${id}`)),
    changeStatus: (id: string, d: any) => api.patch(plm(`/orders/${id}/status`), d),
    updateStatus: (id: string, status: string, notes?: string) => api.patch(plm(`/orders/${id}/status`), { status, notes }),
    getTasks: (id: string) => api.get(plm(`/orders/${id}/tasks`)),
    createTask: (id: string, d: any) => api.post(plm(`/orders/${id}/tasks`), d),
  },
  tasks: {
    list: (q?: any) => api.get(plm('/tasks', q)),
    create: (d: any) => api.post(plm('/tasks'), d),
    myTasks: (userId?: string) => api.get(plm('/tasks/my-tasks', userId ? { userId } : undefined)),
    overdue: () => api.get(plm('/tasks/overdue')),
    get: (id: string) => api.get(plm(`/tasks/${id}`)),
    update: (id: string, d: any) => api.put(plm(`/tasks/${id}`), d),
    delete: (id: string) => api.delete(plm(`/tasks/${id}`)),
    changeStatus: (id: string, d: any) => api.patch(plm(`/tasks/${id}/status`), d),
    updateStatus: (id: string, status: string, actualHrs?: number, notes?: string) => api.patch(plm(`/tasks/${id}/status`), { status, actualHrs, notes }),
  },
  criticalPath: {
    list: (q?: any) => api.get(plm('/critical-path', q)),
    /** Style Card Chart: the company's active Sampling Flows, Style Cards × processes (read-only). */
    chart: () => api.get(plm('/critical-path-chart')),
    /** Excel / PDF of the chart as shown: the filtered rows (in the screen's order) and its process columns. */
    exportChart: (body: { format: 'xlsx' | 'pdf'; flowIds: string[]; processKeys: string[]; today: string; filters: string[] }) =>
      downloadFile(plm('/critical-path-chart/export'), body, `critical-path-chart.${body.format}`),
    create: (d: any) => api.post(plm('/critical-path'), d),
    get: (id: string) => api.get(plm(`/critical-path/${id}`)),
    gantt: (cpId: string) => api.get(plm(`/critical-path/${cpId}/gantt`)),
    getGantt: (cpId: string) => api.get(plm(`/critical-path/${cpId}/gantt`)),
    addTask: (cpId: string, d: any) => api.post(plm(`/critical-path/${cpId}/tasks`), d),
    updateTask: (cpId: string, taskId: string, d: any) => api.put(plm(`/critical-path/${cpId}/tasks/${taskId}`), d),
    updateTaskStatus: (cpId: string, taskId: string, status: string) => api.patch(plm(`/critical-path/${cpId}/tasks/${taskId}/status`), { status }),
    deleteTask: (cpId: string, taskId: string) => api.delete(plm(`/critical-path/${cpId}/tasks/${taskId}`)),
  },
  documents: {
    list: (q?: any) => api.get(plm('/documents', q)),
    create: (d: any) => api.post(plm('/documents'), d),
    upload: (d: any) => api.post(plm('/documents'), d),
    get: (id: string) => api.get(plm(`/documents/${id}`)),
    update: (id: string, d: any) => api.put(plm(`/documents/${id}`), d),
    delete: (id: string) => api.delete(plm(`/documents/${id}`)),
    newVersion: (id: string, d: any) => api.post(plm(`/documents/${id}/new-version`), d),
    versions: (id: string) => api.get(plm(`/documents/${id}/versions`)),
  },
  measurementCharts: {
    list: (q?: any) => api.get(plm('/measurement-charts', q)),
    create: (d: any) => api.post(plm('/measurement-charts'), d),
    get: (id: string) => api.get(plm(`/measurement-charts/${id}`)),
    update: (id: string, d: any) => api.put(plm(`/measurement-charts/${id}`), d),
    delete: (id: string) => api.delete(plm(`/measurement-charts/${id}`)),
    addLine: (id: string, d: any) => api.post(plm(`/measurement-charts/${id}/lines`), d),
    upsertLines: (id: string, lines: any[]) => api.put(plm(`/measurement-charts/${id}/lines`), lines),
    deleteLine: (id: string, lineId: string) => api.delete(plm(`/measurement-charts/${id}/lines/${lineId}`)),
  },
  // Reports
  reports: {
    delayedTasks: (q?: any) => api.get(plm('/reports/delayed-tasks', q)),
    dailyTasks: (q?: any) => api.get(plm('/reports/daily-tasks', q)),
    cancelledTasks: (q?: any) => api.get(plm('/reports/cancelled-tasks', q)),
    sampleCost: (q?: any) => api.get(plm('/reports/sample-cost', q)),
    sampleHistory: (q?: any) => api.get(plm('/reports/sample-history', q)),
    analyseCubes: (q?: any) => api.get(plm('/reports/analyse-cubes', q)),
  },
};

// Cutting Orders (nexuscore-backend/src/modules/cutting) — production floor cutting
// jobs/batches, the only real "shop-floor process" tracking module in the schema today.
export const cuttingApi = {
  list: (q?: { branchId?: string; status?: string; page?: number; limit?: number }) => {
    const params: Record<string, string> = {};
    if (q?.branchId) params.branchId = q.branchId;
    if (q?.status) params.status = q.status;
    if (q?.page != null) params.page = String(q.page);
    if (q?.limit != null) params.limit = String(q.limit);
    const qs = Object.keys(params).length ? `?${new URLSearchParams(params).toString()}` : "";
    return api.get(`/cutting-orders${qs}`);
  },
  get: (id: string) => api.get(`/cutting-orders/${id}`),
};

// Finance / Sales Orders (nexuscore-backend/src/modules/finance, model `Order`) — the
// real Sales Order entity (OrderStatus/OrderType enums), company+branch scoped
// server-side via CurrentUser. Note: frontend/lib/api.ts's `orderApi.getOrders()` calls
// `/orders`, which does not exist (the controller is mounted at `/finance`, so the real
// route is `/finance/orders`) — a pre-existing bug in that client, silently masked
// everywhere it's used by a blanket `.catch(() => [])`. Rather than touch that shared
// file (used elsewhere, out of scope here), this is a correctly-pathed client added
// alongside the other real-data clients (cuttingApi, plmApi) already in this file.
export const financeApi = {
  orders: {
    list: (q?: { status?: string; type?: string }) => {
      const params: Record<string, string> = {};
      if (q?.status) params.status = q.status;
      if (q?.type) params.type = q.type;
      const qs = Object.keys(params).length ? `?${new URLSearchParams(params).toString()}` : "";
      return api.get(`/finance/orders${qs}`);
    }
  }
};

// Item Statement / Stock Control Ledger filters — mirrors item-statement.service.ts's own
// ItemStatementFilters exactly (kept as a plain interface here, not a shared package, since
// frontend/backend don't share a types package in this repo).
export interface ItemStatementFilters {
  dateFrom?: string;
  dateTo?: string;
  receiptType?: number;
  documentOrReceiptNo?: string;
  colorCardId?: string;
  lotBatch?: string;
  warehouseId?: number;
  currentAccountId?: number;
  itemCode?: string;
  itemName?: string;
}

function buildItemStatementQuery(filters?: ItemStatementFilters): string {
  const qs = new URLSearchParams();
  if (filters?.dateFrom) qs.set("dateFrom", filters.dateFrom);
  if (filters?.dateTo) qs.set("dateTo", filters.dateTo);
  if (filters?.receiptType != null) qs.set("receiptType", String(filters.receiptType));
  if (filters?.documentOrReceiptNo) qs.set("documentOrReceiptNo", filters.documentOrReceiptNo);
  if (filters?.colorCardId) qs.set("colorCardId", filters.colorCardId);
  if (filters?.lotBatch) qs.set("lotBatch", filters.lotBatch);
  if (filters?.warehouseId != null) qs.set("warehouseId", String(filters.warehouseId));
  if (filters?.currentAccountId != null) qs.set("currentAccountId", String(filters.currentAccountId));
  if (filters?.itemCode) qs.set("itemCode", filters.itemCode);
  if (filters?.itemName) qs.set("itemName", filters.itemName);
  return qs.toString();
}

// Every editable IM_SerialCard field — shared between Produce (as batch DEFAULTS stamped onto
// every newly-created card, matching the reference legacy screen's own header-becomes-every-row
// behavior) and Update (per-record edits), and between the receipt-scoped PATCH (nested route)
// and the flat, receipt-agnostic PATCH the Serial Cards screen uses. One shape, every call site.
export interface SerialCardFieldValues {
  explanation?: string | null; partyNo?: string | null; qualityTypeId?: number | null;
  resourceId?: number | null; employeeId?: number | null;
  /** "Man. C/A Code" in the reference screen — IM_SerialCard.CurrentAccountId. */
  currentAccountId?: number | null;
  producerSerialCode?: string | null;
  manufacturingDate?: string | null; expirationDate?: string | null; shelfLife?: number | null;
  quantity?: number | null;
  /** "Miktar II" / "3.Miktar" in the reference screen. */
  quantityMT?: number | null; quantity3?: number | null;
  width?: number | null; weight?: number | null; rawWidth?: number | null;
  rawWeight?: number | null; rawLength?: number | null; productLength?: number | null;
  /** "M2" / "Mtul" in the reference screen. */
  weightM2?: number | null; weightMt?: number | null;
  pus?: number | null; fine?: number | null; pieceCount?: number | null;
}

export interface SerialCardUpdateItem extends SerialCardFieldValues {
  id: number;
}

/** `origin=<this browser's ERP address>` for the Serial Card QR link base (see serialCards.detail). */
const qrOriginParam = () =>
  `origin=${encodeURIComponent(typeof window !== "undefined" ? window.location.origin : "")}`;

// Legacy ERP (migrated SQL Server schema, raw-SQL backed)
export const legacyErpApi = {
  warehouses: {
    list: (search?: string) => api.get(`/legacy-erp/warehouses${search ? `?search=${encodeURIComponent(search)}` : ''}`),
    get: (id: number) => api.get(`/legacy-erp/warehouses/${id}`),
    // Preview only — the authoritative code is always (re)generated server-side at create()
    // time; this is just what the Create form shows before Save. See warehouse.service.ts.
    previewNextCode: () => api.get(`/legacy-erp/warehouses/next-code`),
    create: (d: any) => api.post('/legacy-erp/warehouses', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/warehouses/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/warehouses/${id}`),
  },
  // Module ('FABRIC'|'YARN'|'TRIM') + Warehouse scoped config — see warehouse-parameter.service.ts.
  warehouseParameters: {
    get: (module: string, warehouseId: number) => api.get(`/legacy-erp/warehouse-parameters?module=${encodeURIComponent(module)}&warehouseId=${warehouseId}`),
    save: (d: any) => api.put('/legacy-erp/warehouse-parameters', d),
  },
  accounts: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/accounts${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/accounts/${id}`),
    getByCode: (code: string) => api.get(`/legacy-erp/accounts/by-code/${encodeURIComponent(code)}`),
    // Preview only — the authoritative code is always (re)generated server-side at create()
    // time; this is just what the Create form shows before Save. See account.service.ts.
    nextCode: (type: string | number) => api.get(`/legacy-erp/accounts/next-code?type=${encodeURIComponent(String(type))}`),
    create: (d: any) => api.post('/legacy-erp/accounts', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/accounts/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/accounts/${id}`),
    listTab: (id: number, tab: string) => api.get(`/legacy-erp/accounts/${id}/${tab}`),
    createTabRow: (id: number, tab: string, d: any) => api.post(`/legacy-erp/accounts/${id}/${tab}`, d),
    removeTabRow: (id: number, tab: string, lineId: number) => api.delete(`/legacy-erp/accounts/${id}/${tab}/${lineId}`),
    totals: (id: number) => api.get(`/legacy-erp/accounts/${id}/totals/all`),
    listAttachments: (id: number, kind: "document" | "picture") => api.get(`/legacy-erp/accounts/${id}/attachments?kind=${kind}`),
    uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`/legacy-erp/accounts/${id}/attachments`, d),
    removeAttachment: (id: number, attId: number) => api.delete(`/legacy-erp/accounts/${id}/attachments/${attId}`),
    attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}/legacy-erp/accounts/${id}/attachments/${attId}/content`,
    getAttachmentViewToken: (id: number, attId: number) => api.get(`/legacy-erp/accounts/${id}/attachments/${attId}/view-token`),
  },
  trimCards: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/trim-cards${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/trim-cards/${id}`),
    getByCode: (code: string) => api.get(`/legacy-erp/trim-cards/by-code/${encodeURIComponent(code)}`),
    previewNextCode: () => api.get(`/legacy-erp/trim-cards/next-code`),
    create: (d: any) => api.post('/legacy-erp/trim-cards', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/trim-cards/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/trim-cards/${id}`),
    listItems: (id: number) => api.get(`/legacy-erp/trim-cards/${id}/items`),
    createItem: (id: number, d: any) => api.post(`/legacy-erp/trim-cards/${id}/items`, d),
    updateItem: (id: number, itemId: number, d: any) => api.put(`/legacy-erp/trim-cards/${id}/items/${itemId}`, d),
    removeItem: (id: number, itemId: number) => api.delete(`/legacy-erp/trim-cards/${id}/items/${itemId}`),
  },
  // Packing List — IM_PackagingList header + box-range lines, per-size quantities keyed by the
  // Work Order's own "Color‖Size" variant (packing-list.service.ts).
  packingLists: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/packing-lists${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/packing-lists/${id}`),
    previewNextCode: () => api.get(`/legacy-erp/packing-lists/next-code`),
    workOrderContext: (workOrderId: number) => api.get(`/legacy-erp/packing-lists/work-order-context/${workOrderId}`),
    create: (d: any) => api.post('/legacy-erp/packing-lists', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/packing-lists/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/packing-lists/${id}`),
    getLines: (id: number) => api.get(`/legacy-erp/packing-lists/${id}/lines`),
    saveLines: (id: number, lines: any[]) => api.put(`/legacy-erp/packing-lists/${id}/lines`, { lines }),
    summary: (id: number) => api.get(`/legacy-erp/packing-lists/${id}/summary`),
    approve: (id: number) => api.post(`/legacy-erp/packing-lists/${id}/approve`, {}),
    unapprove: (id: number) => api.post(`/legacy-erp/packing-lists/${id}/unapprove`, {}),
  },
  unitSets: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/unit-sets${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/unit-sets/${id}`),
    getByCode: (code: string) => api.get(`/legacy-erp/unit-sets/by-code/${encodeURIComponent(code)}`),
    previewNextCode: () => api.get(`/legacy-erp/unit-sets/next-code`),
    create: (d: any) => api.post('/legacy-erp/unit-sets', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/unit-sets/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/unit-sets/${id}`),
    listItems: (id: number) => api.get(`/legacy-erp/unit-sets/${id}/items`),
    createItem: (id: number, d: any) => api.post(`/legacy-erp/unit-sets/${id}/items`, d),
    updateItem: (id: number, itemId: number, d: any) => api.put(`/legacy-erp/unit-sets/${id}/items/${itemId}`, d),
    removeItem: (id: number, itemId: number) => api.delete(`/legacy-erp/unit-sets/${id}/items/${itemId}`),
  },
  // MA_SizeSet/MA_SizeSetItem — same shape as unitSets above (see size-set.service.ts).
  sizeSets: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/size-sets${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/size-sets/${id}`),
    getByCode: (code: string) => api.get(`/legacy-erp/size-sets/by-code/${encodeURIComponent(code)}`),
    previewNextCode: () => api.get(`/legacy-erp/size-sets/next-code`),
    create: (d: any) => api.post('/legacy-erp/size-sets', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/size-sets/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/size-sets/${id}`),
    listItems: (id: number) => api.get(`/legacy-erp/size-sets/${id}/items`),
    createItem: (id: number, d: any) => api.post(`/legacy-erp/size-sets/${id}/items`, d),
    updateItem: (id: number, itemId: number, d: any) => api.put(`/legacy-erp/size-sets/${id}/items/${itemId}`, d),
    removeItem: (id: number, itemId: number) => api.delete(`/legacy-erp/size-sets/${id}/items/${itemId}`),
  },
  yarnCards: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/yarn-cards${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/yarn-cards/${id}`),
    getByCode: (code: string) => api.get(`/legacy-erp/yarn-cards/by-code/${encodeURIComponent(code)}`),
    previewNextCode: () => api.get(`/legacy-erp/yarn-cards/next-code`),
    create: (d: any) => api.post('/legacy-erp/yarn-cards', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/yarn-cards/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/yarn-cards/${id}`),
    listTab: (id: number, tab: string) => api.get(`/legacy-erp/yarn-cards/${id}/${tab}`),
    createTabRow: (id: number, tab: string, d: any) => api.post(`/legacy-erp/yarn-cards/${id}/${tab}`, d),
    updateTabRow: (id: number, tab: string, lineId: number, d: any) => api.put(`/legacy-erp/yarn-cards/${id}/${tab}/${lineId}`, d),
    removeTabRow: (id: number, tab: string, lineId: number) => api.delete(`/legacy-erp/yarn-cards/${id}/${tab}/${lineId}`),
    listAttachments: (id: number, kind: "document" | "picture") => api.get(`/legacy-erp/yarn-cards/${id}/attachments?kind=${kind}`),
    uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`/legacy-erp/yarn-cards/${id}/attachments`, d),
    removeAttachment: (id: number, attId: number) => api.delete(`/legacy-erp/yarn-cards/${id}/attachments/${attId}`),
    attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}/legacy-erp/yarn-cards/${id}/attachments/${attId}/content`,
  },
  // Fabric Planning — read-only cross-Work-Order report over the exact same data Fabric
  // Requirements/Transaction Details already surface (see fabric-planning.service.ts's own
  // top comment). All filters optional/server-side.
  fabricPlanning: {
    list: (filters?: { orderNo?: string; style?: string; customer?: string; inventory?: string; process?: string; variant?: string; color?: string }) => {
      const params = new URLSearchParams();
      if (filters) for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
      const qs = params.toString();
      return api.get(`/legacy-erp/fabric-planning${qs ? `?${qs}` : ""}`);
    },
  },
  // Yarn Planning — same read-only cross-Work-Order report shape as fabricPlanning above, but
  // sourced from FabricYarnRequirementsService.getYarnRequirements (see yarn-planning.service.ts's
  // own top comment). Transaction Details for a selected row reuses workOrders.requirements.
  // getTransactions verbatim (below) — that endpoint already takes any inventoryId/colorCardId,
  // Fabric or Yarn, with no Fabric-specific logic of its own.
  yarnPlanning: {
    list: (filters?: { orderNo?: string; style?: string; customer?: string; inventory?: string; process?: string; variant?: string; color?: string }) => {
      const params = new URLSearchParams();
      if (filters) for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
      const qs = params.toString();
      return api.get(`/legacy-erp/yarn-planning${qs ? `?${qs}` : ""}`);
    },
  },
  // Trim Planning — same read-only cross-Work-Order report shape as fabricPlanning above, sourced
  // from FabricYarnRequirementsService.getMaterialRequirements(workOrderId, 'trim') (see
  // trim-planning.service.ts's own top comment). Row shape matches fabricPlanning (Consumption/
  // Applicable Qty both real for Trim, unlike Yarn). Transaction Details reuses workOrders.
  // requirements.getTransactions verbatim, same as Fabric/Yarn Planning.
  trimPlanning: {
    list: (filters?: { orderNo?: string; style?: string; customer?: string; inventory?: string; process?: string; variant?: string; color?: string }) => {
      const params = new URLSearchParams();
      if (filters) for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
      const qs = params.toString();
      return api.get(`/legacy-erp/trim-planning${qs ? `?${qs}` : ""}`);
    },
  },
  // Received Allocation — reservation-only linkage between an already-received Inventory Receipt
  // line (Purchase Receipt / Outside Process Receive) and a Work Order line, backed by the real,
  // pre-existing IM_ItemAllocation/IM_ItemAllocationHistory tables (see item-allocation.service.ts's
  // own top comment). Never mutates stock/receipt quantities — only the allocation record.
  itemAllocations: {
    // View Allocations — every live allocation of one receipt line, across all Work Orders.
    receiptItemAllocations: (receiptItemId: number) => api.get(`/legacy-erp/item-allocations/receipt-items/${receiptItemId}`),
    availableReceipts: (workOrderId: number, inventoryId: number, colorCardId?: string | null) => {
      const params = new URLSearchParams({ workOrderId: String(workOrderId), inventoryId: String(inventoryId) });
      if (colorCardId) params.set("colorCardId", colorCardId);
      return api.get(`/legacy-erp/item-allocations/available-receipts?${params.toString()}`);
    },
    list: (workOrderId: number, inventoryId: number, colorCardId?: string | null) => {
      const params = new URLSearchParams({ workOrderId: String(workOrderId), inventoryId: String(inventoryId) });
      if (colorCardId) params.set("colorCardId", colorCardId);
      return api.get(`/legacy-erp/item-allocations?${params.toString()}`);
    },
    save: (dto: {
      id?: number; inventoryReceiptItemId: number; workOrderId: number; inventoryId: number;
      colorCardId?: string | null; inventoryVariantId?: number | null; quantity: number; grossQuantity?: number | null;
    }) => api.post(`/legacy-erp/item-allocations`, dto),
    remove: (id: number) => api.delete(`/legacy-erp/item-allocations/${id}`),
  },
  // Generate Serial Cards — backed by the real, pre-existing IM_SerialCard/IM_SerialTransaction
  // tables (see serial-card.service.ts's own top comment). Fabric receipt lines only.
  serialCards: {
    context: (receiptId: number, itemId: number) =>
      api.get(`/legacy-erp/inventory-receipts/${receiptId}/items/${itemId}/serial-cards/context`),
    list: (receiptId: number, itemId: number) =>
      api.get(`/legacy-erp/inventory-receipts/${receiptId}/items/${itemId}/serial-cards`),
    produce: (receiptId: number, itemId: number, dto: SerialCardFieldValues & { count: number; serialNo?: string | null }) =>
      api.post(`/legacy-erp/inventory-receipts/${receiptId}/items/${itemId}/serial-cards`, dto),
    update: (receiptId: number, itemId: number, items: SerialCardUpdateItem[]) =>
      api.patch(`/legacy-erp/inventory-receipts/${receiptId}/items/${itemId}/serial-cards`, items),
    // Flat, receipt-agnostic routes for the dedicated Serial Cards list view — a row there can
    // belong to any receipt item, so these don't need a :receiptId/:itemId in the path. Same
    // underlying SerialCardService.update()/remove() the nested routes above already use.
    listAll: (params?: {
      receiptItemId?: number; inventoryId?: number; workOrderId?: number; search?: string;
      serialNo?: string; inventoryQuery?: string; receiptNo?: string; workOrderNo?: string;
      variantQuery?: string; dateFrom?: string; dateTo?: string; status?: "has" | "none";
      /** Party No column filter — sent as repeated ?partyNo= (values may contain commas). */
      partyNo?: string[];
      skip?: number; take?: number;
    }) => {
      const qs = new URLSearchParams();
      if (params) for (const [k, v] of Object.entries(params)) {
        if (Array.isArray(v)) v.forEach((x) => qs.append(k, String(x)));
        else if (v != null && v !== "") qs.set(k, String(v));
      }
      const s = qs.toString();
      return api.get(`/legacy-erp/serial-cards${s ? `?${s}` : ""}`);
    },
    updateFlat: (items: SerialCardUpdateItem[]) => api.patch(`/legacy-erp/serial-cards`, items),
    // One card with its production details + Yarn Recipe; byCode = lookup by Serial No (scan).
    // `origin` (this browser's ERP address) is the QR link base until the server's
    // QR_PUBLIC_BASE_URL is set.
    detail: (id: number) => api.get(`/legacy-erp/serial-cards/${id}/detail?${qrOriginParam()}`),
    // Label printing — the cards in this order, each with its Yarn Recipe (the QR holds the data as text).
    labels: (ids: number[]) => api.get(`/legacy-erp/serial-cards/labels?ids=${ids.join(",")}`),
    byCode: (code: string) => api.get(`/legacy-erp/serial-cards/by-code/${encodeURIComponent(code.trim())}?${qrOriginParam()}`),
    // "Assign to Qty" — splits each receipt line's unassigned quantity equally across the given cards.
    assignQuantity: (ids: number[]) => api.patch(`/legacy-erp/serial-cards/assign-quantity`, { ids }),
    remove: (id: number) => api.delete(`/legacy-erp/serial-cards/${id}`),
  },
  workOrders: {
    // Plain string keeps the existing search-box call site unchanged; the object form adds the
    // optional styleCardId filter (Style Card's own Order Info tab) without a second method.
    list: (opts?: string | { search?: string; styleCardId?: string }, paging?: PageRequest) => {
      const o = typeof opts === "string" ? { search: opts } : opts || {};
      const qs = new URLSearchParams();
      if (o.search) qs.set("search", o.search);
      if (o.styleCardId) qs.set("styleCardId", o.styleCardId);
      const q = qs.toString();
      return api.get(withPaging(`/legacy-erp/work-orders${q ? `?${q}` : ""}`, paging));
    },
    get: (id: number) => api.get(`/legacy-erp/work-orders/${id}`),
    // Order History — every saved receipt / order line of this Work Order (read only, company scoped).
    history: (id: number) => api.get(`/legacy-erp/work-orders/${id}/history`),
    previewNextCode: () => api.get(`/legacy-erp/work-orders/next-code`),
    create: (d: any) => api.post('/legacy-erp/work-orders', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/work-orders/${id}`, d),
    remove: (id: number) => api.delete(`/legacy-erp/work-orders/${id}`),
    listItems: (id: number) => api.get(`/legacy-erp/work-orders/${id}/items`),
    upsertItems: (id: number, lines: any[]) => api.put(`/legacy-erp/work-orders/${id}/items`, lines),
    styleRowLinks: () => api.get(`/legacy-erp/work-orders/style-row-links`),
    listItemVariants: (itemId: number) => api.get(`/legacy-erp/work-orders/items/${itemId}/variants`),
    upsertItemVariants: (itemId: number, lines: any[]) => api.put(`/legacy-erp/work-orders/items/${itemId}/variants`, lines),
    listTab: (id: number, tab: string) => api.get(`/legacy-erp/work-orders/${id}/${tab}`),
    createTabRow: (id: number, tab: string, d: any) => api.post(`/legacy-erp/work-orders/${id}/${tab}`, d),
    updateTabRow: (id: number, tab: string, lineId: number, d: any) => api.put(`/legacy-erp/work-orders/${id}/${tab}/${lineId}`, d),
    removeTabRow: (id: number, tab: string, lineId: number) => api.delete(`/legacy-erp/work-orders/${id}/${tab}/${lineId}`),
    listBom: (id: number, lineType: "fabric" | "trim" | "ornament" | "process") => api.get(`/legacy-erp/work-orders/${id}/bom/${lineType}`),
    upsertBom: (id: number, lineType: "fabric" | "trim" | "ornament" | "process", lines: any[]) => api.put(`/legacy-erp/work-orders/${id}/bom/${lineType}`, lines),
    // Read only — the Style Card BOM mapped into this Work Order's BOM line shape, per lineType.
    // Nothing is written; the lines are persisted by the Work Order's Save (BomTab → upsertBom).
    previewBomTransferFromStyleCard: (id: number, styleCardId: string, lineType?: "fabric" | "trim" | "ornament" | "process") =>
      api.get(`/legacy-erp/work-orders/${id}/bom/style-card-transfer?styleCardId=${encodeURIComponent(styleCardId)}${lineType ? `&lineType=${lineType}` : ""}`),
    // Read only — per BOM type: { initialized (own MA_Recipe header), lines (saved count) }.
    bomStatus: (id: number) => api.get(`/legacy-erp/work-orders/${id}/bom-status`),
    // Read only — every (material, Material Color) of this BOM type ever saved with a Production Color.
    bomMappingHistory: (id: number, lineType: "fabric" | "trim" | "ornament" | "process") =>
      api.get(`/legacy-erp/work-orders/${id}/bom/${lineType}/mapping-history`),
    // Cutting Card / Cutting Entry — one per (Work Order, Production Color, Fabric); see
    // cutting-card.service.ts. get() is also the get-or-create call (idempotent, safe to call on
    // every screen open — it never creates a duplicate card for the same Work Order + Color + Fabric).
    cuttingCard: {
      // Main screen — every real Production Color on this Work Order, with per-size Order/Will-Be-Cut.
      getMatrix: (workOrderId: number) => api.get(`/legacy-erp/work-orders/${workOrderId}/cutting-card/matrix`),
      // Applicable Fabrics for one color — populates the Cutting Entry screen's own Fabric dropdown.
      listFabrics: (workOrderId: number, productionColor: string) =>
        api.get(`/legacy-erp/work-orders/${workOrderId}/cutting-card/fabrics?color=${encodeURIComponent(productionColor)}`),
      // Already-saved Cut Qty summed across every Fabric for one color — the main screen's own
      // read-only preview panel for the currently-selected color.
      getColorTotals: (workOrderId: number, productionColor: string) =>
        api.get(`/legacy-erp/work-orders/${workOrderId}/cutting-card/color-totals?color=${encodeURIComponent(productionColor)}`),
      get: (workOrderId: number, productionColor: string, materialKey: string, materialLabel?: string) =>
        api.get(`/legacy-erp/work-orders/${workOrderId}/cutting-card?color=${encodeURIComponent(productionColor)}&materialKey=${encodeURIComponent(materialKey)}&materialLabel=${encodeURIComponent(materialLabel || "")}`),
      // Cutting Analysis Detail panel (Marker No/Spreader/CAD Operator/Cutter/Special Code/
      // Explanation/Fabric Type/Marker Weight/Plies/Count/Sent for Cutting/Increase/Return/End of
      // Roll/Clipping/Marker+Actual Grams) — one flat save for the whole panel.
      saveDetail: (workOrderId: number, productionColor: string, materialKey: string, materialLabel: string, detail: Record<string, any>) =>
        api.post(`/legacy-erp/work-orders/${workOrderId}/cutting-card/detail?color=${encodeURIComponent(productionColor)}&materialKey=${encodeURIComponent(materialKey)}&materialLabel=${encodeURIComponent(materialLabel)}`, detail),
      // Cutting Entries log — one real, persisted row per actual cutting batch (Date/Factory/Party
      // No/Document/Explanation + its own per-size quantities). Cut Qty on the summary grid is
      // always the SUM of these, never a second independently-editable number.
      addEntry: (workOrderId: number, productionColor: string, materialKey: string, materialLabel: string) =>
        api.post(`/legacy-erp/work-orders/${workOrderId}/cutting-card/entries?color=${encodeURIComponent(productionColor)}&materialKey=${encodeURIComponent(materialKey)}&materialLabel=${encodeURIComponent(materialLabel)}`, {}),
      updateEntry: (workOrderId: number, productionColor: string, materialKey: string, materialLabel: string, entryId: string, patch: { date?: string | null; factoryId?: number | null; partyNo?: string | null; document?: string | null; explanation?: string | null }) =>
        api.put(`/legacy-erp/work-orders/${workOrderId}/cutting-card/entries/${entryId}?color=${encodeURIComponent(productionColor)}&materialKey=${encodeURIComponent(materialKey)}&materialLabel=${encodeURIComponent(materialLabel)}`, patch),
      setEntrySize: (workOrderId: number, productionColor: string, materialKey: string, materialLabel: string, entryId: string, sizeCode: string, quantity: number) =>
        api.post(`/legacy-erp/work-orders/${workOrderId}/cutting-card/entries/${entryId}/size?color=${encodeURIComponent(productionColor)}&materialKey=${encodeURIComponent(materialKey)}&materialLabel=${encodeURIComponent(materialLabel)}`, { sizeCode, quantity }),
      deleteEntry: (workOrderId: number, productionColor: string, materialKey: string, materialLabel: string, entryId: string) =>
        api.delete(`/legacy-erp/work-orders/${workOrderId}/cutting-card/entries/${entryId}?color=${encodeURIComponent(productionColor)}&materialKey=${encodeURIComponent(materialKey)}&materialLabel=${encodeURIComponent(materialLabel)}`),
      // Complete-Order Cutting — every Production Color of the Work Order for one Fabric, with one
      // size-wise summary added up across the colors. Entries are added/edited/deleted through the
      // per-color addEntry/updateEntry/setEntrySize/deleteEntry above with the entry's own color.
      listOrderFabrics: (workOrderId: number) => api.get(`/legacy-erp/work-orders/${workOrderId}/cutting-card/order/fabrics`),
      getOrder: (workOrderId: number, materialKey: string) =>
        api.get(`/legacy-erp/work-orders/${workOrderId}/cutting-card/order?materialKey=${encodeURIComponent(materialKey)}`),
    },
    // Fabric/Yarn Requirements — reuses the Work Order's own BOM (fabric) and Fabric Card Yarn
    // Recipe (yarn) as its data source; see fabric-yarn-requirements.service.ts.
    requirements: {
      getGrid: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.get(`/legacy-erp/work-orders/${workOrderId}/requirements?type=${type}`),
      getSaved: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.get(`/legacy-erp/work-orders/${workOrderId}/requirements/saved?type=${type}`),
      getTotal: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.get(`/legacy-erp/work-orders/${workOrderId}/requirements/total?type=${type}`),
      // Real (regardless-of-IsDeleted) existence check on MA_Requirement — lets the Requirements
      // screen's own reload tell "never saved" apart from "saved, then explicitly Delete/Delete-All'd"
      // instead of silently falling back to a live BOM/Recipe preview of what was just deleted.
      hasHistory: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.get(`/legacy-erp/work-orders/${workOrderId}/requirements/has-history?type=${type}`),
      getManufacturingQuantity: (workOrderId: number) => api.get(`/legacy-erp/work-orders/${workOrderId}/requirements/manufacturing-quantity`),
      // Which BOM Calculate uses (the Work Order's own copy or the Style Card's live BOM) and how
      // it differs from the Style Card's current BOM; refreshBomFromStyleCard replaces the Work
      // Order's own lines of that type with the Style Card's current ones.
      getBomSource: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.get(`/legacy-erp/work-orders/${workOrderId}/requirements/bom-source?type=${type}`),
      refreshBomFromStyleCard: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.post(`/legacy-erp/work-orders/${workOrderId}/requirements/refresh-bom-from-style-card?type=${type}`, {}),
      // Multi-Color BOM mapping validation — additive, non-fatal warnings only (see the service's
      // own comment on why Calculate/Save never throw for this).
      getMappingWarnings: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.get(`/legacy-erp/work-orders/${workOrderId}/requirements/mapping-warnings?type=${type}`),
      // inventoryId/colorCardId optional — when passed (clicking a specific item on the
      // Requirements/Total Requirements grid), scopes receipts down to exactly that material.
      // exactColor (Fabric Planning) — a row without a Material Color lists only receipts without one.
      getTransactions: (workOrderId: number, filter?: { inventoryId?: number | null; colorCardId?: string | null; exactColor?: boolean }) => {
        const qs = new URLSearchParams();
        if (filter?.inventoryId != null) qs.set("inventoryId", String(filter.inventoryId));
        if (filter?.colorCardId) qs.set("colorCardId", filter.colorCardId);
        if (filter?.exactColor) qs.set("exactColor", "1");
        const q = qs.toString();
        return api.get(`/legacy-erp/work-orders/${workOrderId}/requirements/transactions${q ? `?${q}` : ""}`);
      },
      calculate: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.post(`/legacy-erp/work-orders/${workOrderId}/requirements/calculate?type=${type}`, {}),
      save: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.post(`/legacy-erp/work-orders/${workOrderId}/requirements/save?type=${type}`, {}),
      // Requirement locking — real, persistent, database-enforced (MA_WorkOrder's own per-type
      // lock-flag columns; see fabric-yarn-requirements.service.ts). Scoped per Work Order AND per
      // Requirement type, matching the existing 3 independent column triples.
      getLockStatus: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.get(`/legacy-erp/work-orders/${workOrderId}/requirements/lock-status?type=${type}`),
      lock: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.post(`/legacy-erp/work-orders/${workOrderId}/requirements/lock?type=${type}`, {}),
      unlock: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.post(`/legacy-erp/work-orders/${workOrderId}/requirements/unlock?type=${type}`, {}),
      // Deletes exactly ONE saved Requirement record — recordId is a real MA_Requirement.RecId
      // (getSaved's own `id` field), never a bulk "delete everything of this type" call.
      deleteRecord: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn", recordId: number | string) => api.delete(`/legacy-erp/work-orders/${workOrderId}/requirements/${recordId}?type=${type}`),
      // Scoped to exactly ONE Requirement type (whichever screen/tab this is called from) — never
      // deletes the other two types' records. See the backend's own comment on why this used to
      // be a bug (deleted all three types at once regardless of `type`).
      deleteAll: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn") => api.delete(`/legacy-erp/work-orders/${workOrderId}/requirements/all?type=${type}`),
      // Manual requirement rows (2026-12-29): any item added by hand, optional per-size direct quantities (row = their sum).
      addManual: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn", body: ManualRequirementInput) =>
        api.post(`/legacy-erp/work-orders/${workOrderId}/requirements/manual?type=${type}`, body),
      updateManual: (workOrderId: number, type: "fabric" | "trim" | "ornament" | "yarn", recordId: number, body: ManualRequirementInput) =>
        api.put(`/legacy-erp/work-orders/${workOrderId}/requirements/manual/${recordId}?type=${type}`, body),
      // Manual Material Color selection on this screen (Fabric/Trim only) — lineId is a live
      // requirement row's own `id` (a real MA_RecipeItem.id when the Work Order already owns this
      // lineType's BOM, or a StyleBomLine.id while still on the Style Card fallback; the backend
      // transparently promotes the fallback into a real, independently-editable BOM line on first edit).
      setMaterialColor: (workOrderId: number, type: "fabric" | "trim" | "ornament", lineId: string | number, colorCardId: string | null) =>
        api.post(`/legacy-erp/work-orders/${workOrderId}/requirements/material-color?type=${type}`, { lineId: String(lineId), colorCardId }),
      // Manual Consumption edit (this BOM line's own per-unit Quantity) — same fallback-promotion
      // rules as setMaterialColor above.
      setConsumption: (workOrderId: number, type: "fabric" | "trim" | "ornament", lineId: string | number, quantity: number) =>
        api.post(`/legacy-erp/work-orders/${workOrderId}/requirements/consumption?type=${type}`, { lineId: String(lineId), quantity }),
    },
  },
  fabricCards: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/fabric-cards${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/fabric-cards/${id}`),
    getByCode: (code: string) => api.get(`/legacy-erp/fabric-cards/by-code/${encodeURIComponent(code)}`),
    previewNextCode: () => api.get(`/legacy-erp/fabric-cards/next-code`),
    create: (d: any) => api.post('/legacy-erp/fabric-cards', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/fabric-cards/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/fabric-cards/${id}`),
    listTab: (id: number, tab: string) => api.get(`/legacy-erp/fabric-cards/${id}/${tab}`),
    createTabRow: (id: number, tab: string, d: any) => api.post(`/legacy-erp/fabric-cards/${id}/${tab}`, d),
    updateTabRow: (id: number, tab: string, lineId: number, d: any) => api.put(`/legacy-erp/fabric-cards/${id}/${tab}/${lineId}`, d),
    removeTabRow: (id: number, tab: string, lineId: number) => api.delete(`/legacy-erp/fabric-cards/${id}/${tab}/${lineId}`),
    listAttachments: (id: number, kind: "document" | "picture") => api.get(`/legacy-erp/fabric-cards/${id}/attachments?kind=${kind}`),
    uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`/legacy-erp/fabric-cards/${id}/attachments`, d),
    removeAttachment: (id: number, attId: number) => api.delete(`/legacy-erp/fabric-cards/${id}/attachments/${attId}`),
    attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}/legacy-erp/fabric-cards/${id}/attachments/${attId}/content`,
    // colorCardId omitted/null -> the Fabric's Common/Overall recipe; a real ColorCard.id -> that
    // one color's own override recipe (exact match — the Color-Specific-then-Common PRIORITY used
    // by actual Yarn Requirement calculation lives entirely in the backend's
    // FabricYarnRecipeService.resolveEffectiveRecipe, never duplicated here).
    getYarnRecipe: (id: number, colorCardId?: string | null) =>
      api.get(`/legacy-erp/fabric-cards/${id}/yarn-recipe${colorCardId ? `?colorCardId=${encodeURIComponent(colorCardId)}` : ""}`),
    upsertYarnRecipe: (id: number, lines: any[], colorCardId?: string | null) =>
      api.put(`/legacy-erp/fabric-cards/${id}/yarn-recipe${colorCardId ? `?colorCardId=${encodeURIComponent(colorCardId)}` : ""}`, lines),
    // "The actual available colors/variants for the selected fabric" — see the backend's own
    // listAvailableColors comment for exactly which colors this includes.
    listYarnRecipeColors: (id: number) => api.get(`/legacy-erp/fabric-cards/${id}/yarn-recipe/colors`),
    // One summary row per bucket that actually HAS rows saved (Common if any, plus each color with
    // a real saved override) — the Yarn Recipe list screen's data source. See the backend's own
    // listRecipeSummaries comment.
    getYarnRecipeSummary: (id: number) => api.get(`/legacy-erp/fabric-cards/${id}/yarn-recipe/summary`),
  },
  purchaseOrders: {
    // `workOrderId`: only orders with a line for that Work Order (Task Center link).
    list: (search?: string, approvalStatus?: "all" | "approved" | "unapproved" | "rejected", paging?: PageRequest, workOrderId?: number | null) => {
      const qs = new URLSearchParams();
      if (search) qs.set("search", search);
      if (approvalStatus) qs.set("approvalStatus", approvalStatus);
      if (workOrderId) qs.set("workOrderId", String(workOrderId));
      const query = qs.toString();
      return api.get(withPaging(`/legacy-erp/purchase-orders${query ? `?${query}` : ''}`, paging));
    },
    get: (id: number) => api.get(`/legacy-erp/purchase-orders/${id}`),
    getByReceiptNo: (receiptNo: string) => api.get(`/legacy-erp/purchase-orders/by-receipt-no/${encodeURIComponent(receiptNo)}`),
    previewNextReceiptNo: () => api.get(`/legacy-erp/purchase-orders/next-receipt-no`),
    create: (d: any) => api.post('/legacy-erp/purchase-orders', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/purchase-orders/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/purchase-orders/${id}`),
    listItems: (id: number) => api.get(`/legacy-erp/purchase-orders/${id}/items`),
    createItem: (id: number, d: any) => api.post(`/legacy-erp/purchase-orders/${id}/items`, d),
    updateItem: (id: number, itemId: number, d: any) => api.put(`/legacy-erp/purchase-orders/${id}/items/${itemId}`, d),
    removeItem: (id: number, itemId: number) => api.delete(`/legacy-erp/purchase-orders/${id}/items/${itemId}`),
    // Variant breakdown (Variant2 column) — the composite Variant1+Variant2 combinations
    // available for a given inventory item (item-master-driven, not order-specific), plus
    // CRUD for the per-line variant quantity rows.
    itemVariantOptions: (inventoryId: number) => api.get(`/legacy-erp/purchase-orders/item-variant-options/${inventoryId}`),
    // Purchase Receipt -> Current Account -> right-click -> Pending Orders — POs for this
    // account with real outstanding quantity, grouped with their pending lines. See
    // purchase-order.service.ts's listPending() for how PendingQty is computed.
    listPending: (currentAccountId: number) => api.get(`/legacy-erp/purchase-orders/pending?currentAccountId=${currentAccountId}`),
    // Universal Action Menu -> Return/Purchase Receipt submenu — Purchase Receipt (type 2),
    // Received Connection Receipt (type 11), and Purchase Return (type 122) rows tracing back
    // to this PO. See purchase-order.service.ts's listRelatedReceipts().
    getRelatedReceipts: (id: number) => api.get(`/legacy-erp/purchase-orders/${id}/related-receipts`),
    listItemVariants: (id: number, itemId: number) => api.get(`/legacy-erp/purchase-orders/${id}/items/${itemId}/variants`),
    createItemVariant: (id: number, itemId: number, d: any) => api.post(`/legacy-erp/purchase-orders/${id}/items/${itemId}/variants`, d),
    updateItemVariant: (id: number, itemId: number, variantLineId: number, d: any) => api.put(`/legacy-erp/purchase-orders/${id}/items/${itemId}/variants/${variantLineId}`, d),
    removeItemVariant: (id: number, itemId: number, variantLineId: number) => api.delete(`/legacy-erp/purchase-orders/${id}/items/${itemId}/variants/${variantLineId}`),
    listExplanations: (id: number) => api.get(`/legacy-erp/purchase-orders/${id}/explanations`),
    createExplanation: (id: number, d: { explanationText: string; explanationDate?: string }) => api.post(`/legacy-erp/purchase-orders/${id}/explanations`, d),
    removeExplanation: (id: number, explanationId: number) => api.delete(`/legacy-erp/purchase-orders/${id}/explanations/${explanationId}`),
    listAttachments: (id: number, kind: "document" | "picture") => api.get(`/legacy-erp/purchase-orders/${id}/attachments?kind=${kind}`),
    uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`/legacy-erp/purchase-orders/${id}/attachments`, d),
    removeAttachment: (id: number, attId: number) => api.delete(`/legacy-erp/purchase-orders/${id}/attachments/${attId}`),
    attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}/legacy-erp/purchase-orders/${id}/attachments/${attId}/content`,
    // General Settings -> Approval Configuration — no-op (existing workflow unchanged) whenever
    // approval isn't configured/required for this screen. Same shape as inventoryReceipts' own.
    getApprovalStatus: (id: number) => api.get(`/legacy-erp/purchase-orders/${id}/approval-status`),
    submitForApproval: (id: number) => api.post(`/legacy-erp/purchase-orders/${id}/submit-for-approval`, {}),
    approve: (id: number, remarks?: string) => api.post(`/legacy-erp/purchase-orders/${id}/approve`, { remarks }),
    reject: (id: number, remarks: string) => api.post(`/legacy-erp/purchase-orders/${id}/reject`, { remarks }),
    // Approved -> Draft (reopens editing; the next Save resubmits) — approval:approve permission.
    unapprove: (id: number) => api.post(`/legacy-erp/purchase-orders/${id}/unapprove`, {}),
  },
  // Order Screen Replication — same shape as `purchaseOrders` above (drop-in for
  // PurchaseOrderLineGrid's `api` prop), hitting order-type.controller.ts's generic
  // `/legacy-erp/orders/:receiptType/...` route instead. Purchase Order (type 1) stays on
  // `purchaseOrders` above — this is for Subcontract Order (type 3) and any future order type.
  orders: (receiptType: number) => {
    const base = `/legacy-erp/orders/${receiptType}`;
    return {
      list: (search?: string, approvalStatus?: "all" | "approved" | "unapproved" | "rejected", paging?: PageRequest, workOrderId?: number | null) => {
        const qs = new URLSearchParams();
        if (search) qs.set("search", search);
        if (approvalStatus) qs.set("approvalStatus", approvalStatus);
        if (workOrderId) qs.set("workOrderId", String(workOrderId));
        const query = qs.toString();
        return api.get(withPaging(`${base}${query ? `?${query}` : ''}`, paging));
      },
      get: (id: number) => api.get(`${base}/${id}`),
      getByReceiptNo: (receiptNo: string) => api.get(`${base}/by-receipt-no/${encodeURIComponent(receiptNo)}`),
      previewNextReceiptNo: () => api.get(`${base}/next-receipt-no`),
      create: (d: any) => api.post(base, d),
      update: (id: number, d: any) => api.put(`${base}/${id}`, d),
      delete: (id: number) => api.delete(`${base}/${id}`),
      listItems: (id: number) => api.get(`${base}/${id}/items`),
      createItem: (id: number, d: any) => api.post(`${base}/${id}/items`, d),
      updateItem: (id: number, itemId: number, d: any) => api.put(`${base}/${id}/items/${itemId}`, d),
      removeItem: (id: number, itemId: number) => api.delete(`${base}/${id}/items/${itemId}`),
      itemVariantOptions: (inventoryId: number) => api.get(`${base}/item-variant-options/${inventoryId}`),
      // Receiving screen -> Current Account -> Pending Orders — this order type's own outstanding
      // lines for the account, grouped with their pending quantities. `receivingReceiptType` is
      // required so the backend's approval gate checks the right receiving screen's screenKey
      // (e.g. Outside Process Receive Receipt=11 for Subcontract Order) — see
      // purchase-order.service.ts's listPending().
      listPending: (currentAccountId: number, receivingReceiptType: number) =>
        api.get(`${base}/pending?currentAccountId=${currentAccountId}&receivingReceiptType=${receivingReceiptType}`),
      getRelatedReceipts: (id: number) => api.get(`${base}/${id}/related-receipts`),
      listItemVariants: (id: number, itemId: number) => api.get(`${base}/${id}/items/${itemId}/variants`),
      createItemVariant: (id: number, itemId: number, d: any) => api.post(`${base}/${id}/items/${itemId}/variants`, d),
      updateItemVariant: (id: number, itemId: number, variantLineId: number, d: any) => api.put(`${base}/${id}/items/${itemId}/variants/${variantLineId}`, d),
      removeItemVariant: (id: number, itemId: number, variantLineId: number) => api.delete(`${base}/${id}/items/${itemId}/variants/${variantLineId}`),
      listExplanations: (id: number) => api.get(`${base}/${id}/explanations`),
      createExplanation: (id: number, d: { explanationText: string; explanationDate?: string }) => api.post(`${base}/${id}/explanations`, d),
      removeExplanation: (id: number, explanationId: number) => api.delete(`${base}/${id}/explanations/${explanationId}`),
      listAttachments: (id: number, kind: "document" | "picture") => api.get(`${base}/${id}/attachments?kind=${kind}`),
      uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`${base}/${id}/attachments`, d),
      removeAttachment: (id: number, attId: number) => api.delete(`${base}/${id}/attachments/${attId}`),
      attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}${base}/${id}/attachments/${attId}/content`,
      getApprovalStatus: (id: number) => api.get(`${base}/${id}/approval-status`),
      submitForApproval: (id: number) => api.post(`${base}/${id}/submit-for-approval`, {}),
      approve: (id: number, remarks?: string) => api.post(`${base}/${id}/approve`, { remarks }),
      reject: (id: number, remarks: string) => api.post(`${base}/${id}/reject`, { remarks }),
    };
  },
  // IM_Receipt/IM_ReceiptItem — a separate "physical goods receipt" spine from Purchase Order's
  // IM_OrderReceipt (see inventory-receipt.service.ts's own comment). Same shape as
  // purchaseOrders above minus the variant/explanation endpoints (not part of this screen).
  inventoryReceipts: {
    list: (search?: string, paging?: PageRequest, workOrderId?: number | null) => {
      const qs = new URLSearchParams();
      if (search) qs.set("search", search);
      if (workOrderId) qs.set("workOrderId", String(workOrderId));
      const query = qs.toString();
      return api.get(withPaging(`/legacy-erp/inventory-receipts${query ? `?${query}` : ''}`, paging));
    },
    get: (id: number) => api.get(`/legacy-erp/inventory-receipts/${id}`),
    getByReceiptNo: (receiptNo: string) => api.get(`/legacy-erp/inventory-receipts/by-receipt-no/${encodeURIComponent(receiptNo)}`),
    previewNextReceiptNo: () => api.get(`/legacy-erp/inventory-receipts/next-receipt-no`),
    create: (d: any) => api.post('/legacy-erp/inventory-receipts', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/inventory-receipts/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/inventory-receipts/${id}`),
    listItems: (id: number) => api.get(`/legacy-erp/inventory-receipts/${id}/items`),
    createItem: (id: number, d: any) => api.post(`/legacy-erp/inventory-receipts/${id}/items`, d),
    updateItem: (id: number, itemId: number, d: any) => api.put(`/legacy-erp/inventory-receipts/${id}/items/${itemId}`, d),
    removeItem: (id: number, itemId: number) => api.delete(`/legacy-erp/inventory-receipts/${id}/items/${itemId}`),
    listAttachments: (id: number, kind: "document" | "picture") => api.get(`/legacy-erp/inventory-receipts/${id}/attachments?kind=${kind}`),
    uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`/legacy-erp/inventory-receipts/${id}/attachments`, d),
    removeAttachment: (id: number, attId: number) => api.delete(`/legacy-erp/inventory-receipts/${id}/attachments/${attId}`),
    attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}/legacy-erp/inventory-receipts/${id}/attachments/${attId}/content`,
    // General Settings -> Approval Configuration — no-op (existing workflow unchanged) whenever
    // approval isn't configured/required for this screen. See inventory-receipt.service.ts.
    getApprovalStatus: (id: number) => api.get(`/legacy-erp/inventory-receipts/${id}/approval-status`),
    submitForApproval: (id: number) => api.post(`/legacy-erp/inventory-receipts/${id}/submit-for-approval`, {}),
    approve: (id: number, remarks?: string) => api.post(`/legacy-erp/inventory-receipts/${id}/approve`, { remarks }),
    unapprove: (id: number) => api.post(`/legacy-erp/inventory-receipts/${id}/unapprove`, {}),
    reject: (id: number, remarks: string) => api.post(`/legacy-erp/inventory-receipts/${id}/reject`, { remarks }),
    // Universal Action Menu -> Return/Purchase Receipt submenu — walks back to the originating
    // Purchase Order (if any) and returns its whole receipt family minus this record itself.
    // See inventory-receipt.service.ts's listRelatedReceipts() / ReceiptTraceabilityService.
    getRelatedReceipts: (id: number) => api.get(`/legacy-erp/inventory-receipts/${id}/related-receipts`),
    // "Import Related Receipt" lives on Purchase Return (ReceiptType=122), not here — see
    // legacyErpApi.receipts(receiptType)'s own listRelatedImportable below.
    // Variant breakdown — same shape as legacyErpApi.purchaseOrders' own itemVariantOptions/
    // listItemVariants/createItemVariant/updateItemVariant/removeItemVariant (IM_ItemVariant
    // read-side is identical; the write side targets IM_ReceiptItemVariant instead of
    // IM_OrderReceiptItemVariant — see inventory-receipt.service.ts).
    itemVariantOptions: (inventoryId: number) => api.get(`/legacy-erp/inventory-receipts/item-variant-options/${inventoryId}`),
    listItemVariants: (id: number, itemId: number) => api.get(`/legacy-erp/inventory-receipts/${id}/items/${itemId}/variants`),
    createItemVariant: (id: number, itemId: number, d: any) => api.post(`/legacy-erp/inventory-receipts/${id}/items/${itemId}/variants`, d),
    updateItemVariant: (id: number, itemId: number, variantLineId: number, d: any) => api.put(`/legacy-erp/inventory-receipts/${id}/items/${itemId}/variants/${variantLineId}`, d),
    removeItemVariant: (id: number, itemId: number, variantLineId: number) => api.delete(`/legacy-erp/inventory-receipts/${id}/items/${itemId}/variants/${variantLineId}`),
  },
  // Invoices — the legacy IM_Invoice header, one invoice type per receipt type (invoice.controller.ts);
  // its lines are the linked Inventory Receipt's (edited through inventoryReceipts / receipts(type)).
  invoices: (receiptType: number) => {
    const base = `/legacy-erp/invoices/${receiptType}`;
    return {
      list: (search?: string, paging?: PageRequest) => api.get(withPaging(`${base}${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
      get: (id: number) => api.get(`${base}/${id}`),
      previewNextCode: () => api.get(`${base}/next-code`),
      receiptCandidates: (search?: string, invoiceId?: number | null, paging?: PageRequest, currentAccountId?: number | null) => {
        const qs = new URLSearchParams();
        if (search) qs.set('search', search);
        if (invoiceId) qs.set('invoiceId', String(invoiceId));
        if (currentAccountId) qs.set('currentAccountId', String(currentAccountId));
        const q = qs.toString();
        return api.get(withPaging(`${base}/receipt-candidates${q ? `?${q}` : ''}`, paging));
      },
      /** Create New's Source Receipt picker: the receipt type(s) this invoice type invoices. */
      sourceReceiptTypes: () => api.get(`${base}/source-receipt-types`),
      /** Saved receipts of `sourceType` with lines; already-invoiced ones carry invoiceId / invoiceNo. */
      sourceReceipts: (sourceType: number, search?: string, paging?: PageRequest, currentAccountId?: number | null) => {
        const qs = new URLSearchParams({ sourceType: String(sourceType) });
        if (search) qs.set('search', search);
        if (currentAccountId) qs.set('currentAccountId', String(currentAccountId));
        return api.get(withPaging(`${base}/source-receipts?${qs}`, paging));
      },
      /** A picked receipt's saved header, shaped as the invoice form's fields. */
      sourceReceipt: (receiptId: number) => api.get(`${base}/source-receipts/${receiptId}`),
      create: (d: any) => api.post(base, d),
      /** Create Invoice from a receipt: its existing invoice, or a new one with the receipt's header. */
      createFromReceipt: (receiptId: number) => api.post(`${base}/from-receipt/${receiptId}`, {}),
      update: (id: number, d: any) => api.put(`${base}/${id}`, d),
      delete: (id: number) => api.delete(`${base}/${id}`),
      approve: (id: number) => api.post(`${base}/${id}/approve`, {}),
      unapprove: (id: number) => api.post(`${base}/${id}/unapprove`, {}),
      // Journal Voucher (invoice-journal.service.ts): the approved invoice's server-built JV, or the
      // one it already has ({ created, glReceiptId, glReceiptNo, invoice }); and its reversal.
      createJournal: (id: number) => api.post(`${base}/${id}/journal`, {}),
      reverseJournal: (id: number) => api.post(`${base}/${id}/journal/reverse`, {}),
      // The invoice's own line values (invoice-line.service.ts): one receipt's lines as the invoice
      // shows them, and an edit made on the invoice (the receipt line is never written).
      lines: (id: number, receiptId: number) => api.get(`${base}/${id}/receipts/${receiptId}/lines`),
      updateLine: (id: number, receiptItemId: number, d: any) => api.put(`${base}/${id}/lines/${receiptItemId}`, d),
      listAttachments: (id: number, kind: "document" | "picture") => api.get(`${base}/${id}/attachments?kind=${kind}`),
      uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`${base}/${id}/attachments`, d),
      removeAttachment: (id: number, attId: number) => api.delete(`${base}/${id}/attachments/${attId}`),
      attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}${base}/${id}/attachments/${attId}/content`,
    };
  },
  // Financial Receipt (FI_Receipt) — a genuinely separate legacy entity from IM_Receipt above
  // (see fi-receipt.service.ts's own header comment). Same shape as `inventoryReceipts`.
  financialReceipts: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/financial-receipts${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/financial-receipts/${id}`),
    getByReceiptNo: (receiptNo: string) => api.get(`/legacy-erp/financial-receipts/by-receipt-no/${encodeURIComponent(receiptNo)}`),
    previewNextReceiptNo: () => api.get(`/legacy-erp/financial-receipts/next-receipt-no`),
    /** Post to the GL + supplier/customer ledger (fi-receipt-posting.service.ts). */
    post: (id: number, d: { counterAccountId: number | null; roles?: Record<string, "supplier" | "customer"> }) => api.post(`/legacy-erp/financial-receipts/${id}/post`, d),
    reverse: (id: number) => api.post(`/legacy-erp/financial-receipts/${id}/reverse`, {}),
    create: (d: any) => api.post('/legacy-erp/financial-receipts', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/financial-receipts/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/financial-receipts/${id}`),
    listItems: (id: number) => api.get(`/legacy-erp/financial-receipts/${id}/items`),
    createItem: (id: number, d: any) => api.post(`/legacy-erp/financial-receipts/${id}/items`, d),
    updateItem: (id: number, itemId: number, d: any) => api.put(`/legacy-erp/financial-receipts/${id}/items/${itemId}`, d),
    removeItem: (id: number, itemId: number) => api.delete(`/legacy-erp/financial-receipts/${id}/items/${itemId}`),
    listAttachments: (id: number, kind: "document" | "picture") => api.get(`/legacy-erp/financial-receipts/${id}/attachments?kind=${kind}`),
    uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`/legacy-erp/financial-receipts/${id}/attachments`, d),
    removeAttachment: (id: number, attId: number) => api.delete(`/legacy-erp/financial-receipts/${id}/attachments/${attId}`),
    attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}/legacy-erp/financial-receipts/${id}/attachments/${attId}/content`,
  },
  // Receipt Screen Replication — same shape as `inventoryReceipts` above (drop-in for
  // InventoryReceiptLineGrid's `api` prop and AttachmentsTab's `AttachmentsApi`), just hitting
  // receipt-type.controller.ts's generic `/legacy-erp/receipts/:receiptType/...` route instead.
  // Purchase Receipt (type 1) stays on `inventoryReceipts` above — this is for the other 11.
  receipts: (receiptType: number | number[]) => {
    // A number[] addresses several receipt types at once (list only — e.g. "All types").
    const base = `/legacy-erp/receipts/${Array.isArray(receiptType) ? receiptType.join(",") : receiptType}`;
    return {
      // `subcontractTypeId` — Subcontract Receipts List's own "Subcontractation" filter
      // dropdown; every other caller omits it and gets the exact same rows as before.
      list: (search?: string, subcontractTypeId?: number, paging?: PageRequest, workOrderId?: number | null) => {
        const params = new URLSearchParams();
        if (search) params.set('search', search);
        if (subcontractTypeId !== undefined) params.set('subcontractTypeId', String(subcontractTypeId));
        if (workOrderId) params.set('workOrderId', String(workOrderId));
        const qs = params.toString();
        return api.get(withPaging(`${base}${qs ? `?${qs}` : ''}`, paging));
      },
      get: (id: number) => api.get(`${base}/${id}`),
      getByReceiptNo: (receiptNo: string) => api.get(`${base}/by-receipt-no/${encodeURIComponent(receiptNo)}`),
      previewNextReceiptNo: () => api.get(`${base}/next-receipt-no`),
      create: (d: any) => api.post(base, d),
      update: (id: number, d: any) => api.put(`${base}/${id}`, d),
      delete: (id: number) => api.delete(`${base}/${id}`),
      listItems: (id: number) => api.get(`${base}/${id}/items`),
      createItem: (id: number, d: any) => api.post(`${base}/${id}/items`, d),
      updateItem: (id: number, itemId: number, d: any) => api.put(`${base}/${id}/items/${itemId}`, d),
      removeItem: (id: number, itemId: number) => api.delete(`${base}/${id}/items/${itemId}`),
      // Variant breakdown (Color + Variant1 enhancement) — same shape as legacyErpApi.orders(type)'s
      // own itemVariantOptions/listItemVariants/createItemVariant/updateItemVariant/removeItemVariant,
      // now exposed generically by receipt-type.controller.ts so every non-Purchase-Receipt type
      // (Purchase Return, Outside Process Receive, etc.) gets Variant1 support too, not just
      // Purchase Receipt's own dedicated `inventoryReceipts` client below.
      itemVariantOptions: (inventoryId: number) => api.get(`${base}/item-variant-options/${inventoryId}`),
      listItemVariants: (id: number, itemId: number) => api.get(`${base}/${id}/items/${itemId}/variants`),
      createItemVariant: (id: number, itemId: number, d: any) => api.post(`${base}/${id}/items/${itemId}/variants`, d),
      updateItemVariant: (id: number, itemId: number, variantLineId: number, d: any) => api.put(`${base}/${id}/items/${itemId}/variants/${variantLineId}`, d),
      removeItemVariant: (id: number, itemId: number, variantLineId: number) => api.delete(`${base}/${id}/items/${itemId}/variants/${variantLineId}`),
      listAttachments: (id: number, kind: "document" | "picture") => api.get(`${base}/${id}/attachments?kind=${kind}`),
      uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`${base}/${id}/attachments`, d),
      removeAttachment: (id: number, attId: number) => api.delete(`${base}/${id}/attachments/${attId}`),
      attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}${base}/${id}/attachments/${attId}/content`,
      // General Settings -> Approval Configuration — same shape as inventoryReceipts' own,
      // now exposed generically by receipt-type.controller.ts (Purchase Return, Received
      // Connection Receipt, etc. previously had no Approve/Reject route at all).
      getApprovalStatus: (id: number) => api.get(`${base}/${id}/approval-status`),
      submitForApproval: (id: number) => api.post(`${base}/${id}/submit-for-approval`, {}),
      approve: (id: number, remarks?: string) => api.post(`${base}/${id}/approve`, { remarks }),
      unapprove: (id: number) => api.post(`${base}/${id}/unapprove`, {}),
      reject: (id: number, remarks: string) => api.post(`${base}/${id}/reject`, { remarks }),
      // Universal Action Menu -> Return/Purchase Receipt submenu — same shared traceability
      // walk as inventoryReceipts' own, now available for Purchase Return, Received Connection
      // Receipt, and every other generic receipt type.
      getRelatedReceipts: (id: number) => api.get(`${base}/${id}/related-receipts`),
      // Universal Action Menu -> "Import Related Receipt" — Purchase Return (122) only; the
      // backend rejects this call for any other receiptType (see receipt-type.controller.ts's
      // own guard). Current-Account-aware source picker over Receipt Type 2/11 lines — see
      // inventory-receipt.service.ts's listRelatedImportable().
      listRelatedImportable: (currentAccountId: number) => api.get(`${base}/related-lines?currentAccountId=${currentAccountId}`),
    };
  },
  // "00-Purchase Contract" / "00-Sale Contract" — same shape as `receipts` above (drop-in for
  // ContractLineGrid's `api` prop and AttachmentsTab's `AttachmentsApi`), hitting
  // contract.controller.ts's generic `/legacy-erp/contracts/:receiptType/...` route. Both
  // contract kinds share this one client, parameterized by receiptType — no dedicated "master"
  // route exists here (unlike inventoryReceipts/receipts).
  contracts: (receiptType: number) => {
    const base = `/legacy-erp/contracts/${receiptType}`;
    return {
      list: (search?: string, paging?: PageRequest) => api.get(withPaging(`${base}${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
      get: (id: number) => api.get(`${base}/${id}`),
      getByReceiptNo: (receiptNo: string) => api.get(`${base}/by-receipt-no/${encodeURIComponent(receiptNo)}`),
      previewNextReceiptNo: () => api.get(`${base}/next-receipt-no`),
      create: (d: any) => api.post(base, d),
      update: (id: number, d: any) => api.put(`${base}/${id}`, d),
      delete: (id: number) => api.delete(`${base}/${id}`),
      listItems: (id: number) => api.get(`${base}/${id}/items`),
      createItem: (id: number, d: any) => api.post(`${base}/${id}/items`, d),
      updateItem: (id: number, itemId: number, d: any) => api.put(`${base}/${id}/items/${itemId}`, d),
      removeItem: (id: number, itemId: number) => api.delete(`${base}/${id}/items/${itemId}`),
      listAttachments: (id: number, kind: "document" | "picture") => api.get(`${base}/${id}/attachments?kind=${kind}`),
      uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`${base}/${id}/attachments`, d),
      removeAttachment: (id: number, attId: number) => api.delete(`${base}/${id}/attachments/${attId}`),
      attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}${base}/${id}/attachments/${attId}/content`,
    };
  },
  trimInventoryCards: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/trim-inventory-cards${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/trim-inventory-cards/${id}`),
    getByCode: (code: string) => api.get(`/legacy-erp/trim-inventory-cards/by-code/${encodeURIComponent(code)}`),
    previewNextCode: () => api.get(`/legacy-erp/trim-inventory-cards/next-code`),
    create: (d: any) => api.post('/legacy-erp/trim-inventory-cards', d),
    update: (id: number, d: any) => api.put(`/legacy-erp/trim-inventory-cards/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/trim-inventory-cards/${id}`),
    listTab: (id: number, tab: string) => api.get(`/legacy-erp/trim-inventory-cards/${id}/${tab}`),
    createTabRow: (id: number, tab: string, d: any) => api.post(`/legacy-erp/trim-inventory-cards/${id}/${tab}`, d),
    updateTabRow: (id: number, tab: string, lineId: number, d: any) => api.put(`/legacy-erp/trim-inventory-cards/${id}/${tab}/${lineId}`, d),
    removeTabRow: (id: number, tab: string, lineId: number) => api.delete(`/legacy-erp/trim-inventory-cards/${id}/${tab}/${lineId}`),
    listAttachments: (id: number, kind: "document" | "picture") => api.get(`/legacy-erp/trim-inventory-cards/${id}/attachments?kind=${kind}`),
    uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`/legacy-erp/trim-inventory-cards/${id}/attachments`, d),
    removeAttachment: (id: number, attId: number) => api.delete(`/legacy-erp/trim-inventory-cards/${id}/attachments/${attId}`),
    attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}/legacy-erp/trim-inventory-cards/${id}/attachments/${attId}/content`,
  },
  // Item Statement / Stock Control Ledger — reachable from Trim/Fabric/Yarn/Inventory Card
  // List's "View Statement" row action (itemId = the row's real IM_Item.RecId), or standalone
  // (no itemId) as a general ledger across items. Same backend tables/direction rules either way
  // — see item-statement.service.ts.
  itemStatement: {
    get: (itemId: number | null, filters?: ItemStatementFilters) => {
      const query = buildItemStatementQuery(filters);
      const path = itemId != null ? `/legacy-erp/inventory-items/${itemId}/statement` : `/legacy-erp/inventory-items/ledger`;
      return api.get(`${path}${query ? `?${query}` : ''}`);
    },
    getDetailed: (itemId: number | null, filters?: ItemStatementFilters, dimensions?: { color?: boolean; lot?: boolean; warehouse?: boolean }) => {
      const qs = new URLSearchParams(buildItemStatementQuery(filters));
      if (dimensions?.color) qs.set("dimColor", "true");
      if (dimensions?.lot) qs.set("dimLot", "true");
      if (dimensions?.warehouse) qs.set("dimWarehouse", "true");
      const query = qs.toString();
      const path = itemId != null ? `/legacy-erp/inventory-items/${itemId}/statement/detailed` : `/legacy-erp/inventory-items/ledger/detailed`;
      return api.get(`${path}${query ? `?${query}` : ''}`);
    },
  },
  // Unified read-only aggregation over Fabric/Yarn/Trim (Inventory Card List) — see
  // inventory-card.service.ts; never writes, each card type is still created/edited through
  // its own existing screen/API above.
  inventoryCards: {
    list: (params?: { search?: string; sortBy?: string; sortDir?: "asc" | "desc"; sourceType?: string }, paging?: PageRequest) => {
      const qs = new URLSearchParams();
      if (params?.search) qs.set("search", params.search);
      if (params?.sourceType) qs.set("sourceType", params.sourceType);
      if (!paging && params?.sortBy) qs.set("sortBy", params.sortBy);
      if (!paging && params?.sortDir) qs.set("sortDir", params.sortDir);
      const query = qs.toString();
      return api.get(withPaging(`/legacy-erp/inventory-cards${query ? `?${query}` : ''}`, paging));
    },
  },
  // Full-CRUD "Master Lookup" management screens (Fab Type Master today; any future master
  // added purely via backend config reuses these exact same calls with a different `key`).
  masterLookup: {
    meta: (key: string) => api.get(`/legacy-erp/master-lookup/${key}/meta`),
    list: (key: string, search?: string) => api.get(`/legacy-erp/master-lookup/${key}${search ? `?search=${encodeURIComponent(search)}` : ''}`),
    create: (key: string, d: { code: string; name: string }) => api.post(`/legacy-erp/master-lookup/${key}`, d),
    update: (key: string, id: number, d: { code: string; name: string; active?: boolean }) => api.put(`/legacy-erp/master-lookup/${key}/${id}`, d),
    delete: (key: string, id: number) => api.delete(`/legacy-erp/master-lookup/${key}/${id}`),
  },
  // Chart of Accounts — the legacy GL_Account table (gl-account.controller.ts). delete is a soft
  // delete that the server refuses (409) while any record still references the account.
  glAccounts: {
    list: (search?: string) => api.get(`/legacy-erp/gl-accounts${search ? `?search=${encodeURIComponent(search)}` : ''}`),
    get: (id: number) => api.get(`/legacy-erp/gl-accounts/${id}`),
    create: (d: Record<string, any>) => api.post(`/legacy-erp/gl-accounts`, d),
    update: (id: number, d: Record<string, any>) => api.put(`/legacy-erp/gl-accounts/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/gl-accounts/${id}`),
    // Account Card tabs (read-only, posted vouchers only — gl-balance.service.ts).
    monthly: (id: number, q: { year: number; forexId?: number | null }) =>
      api.get(`/legacy-erp/gl-accounts/${id}/monthly?year=${q.year}${q.forexId ? `&forexId=${q.forexId}` : ''}`),
    forexBreakdown: (id: number, q: { yearBased?: boolean } = {}) =>
      api.get(`/legacy-erp/gl-accounts/${id}/forex-breakdown${q.yearBased ? '?yearBased=1' : ''}`),
  },
  // VAT accounts (gl-vat-account.service.ts → GL_VatAccountSetting): the company's Input / Output VAT
  // GL account that invoice JVs post VAT to. { inputVatAccountId, inputVatAccountCode/Name, output… }.
  glVatAccounts: {
    get: () => api.get(`/legacy-erp/gl-vat-accounts`),
    update: (d: { inputVatAccountId?: number | null; outputVatAccountId?: number | null; defaultVatRate?: string | null; defaultVatMode?: 0 | 1 | null }) => api.put(`/legacy-erp/gl-vat-accounts`, d),
  },
  // GL Receipts — the legacy GL_Receipt / GL_ReceiptItem / GL_ReceiptAttachment tables
  // (gl-receipt.controller.ts). Header Debit/Credit are kept = the sum of the lines by the server.
  glReceipts: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/gl-receipts${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/gl-receipts/${id}`),
    getByReceiptNo: (receiptNo: string) => api.get(`/legacy-erp/gl-receipts/by-receipt-no/${encodeURIComponent(receiptNo)}`),
    previewNextReceiptNo: () => api.get(`/legacy-erp/gl-receipts/next-receipt-no`),
    accountBalance: (accountId: number) => api.get(`/legacy-erp/gl-receipts/account-balance/${accountId}`),
    create: (d: Record<string, any>) => api.post('/legacy-erp/gl-receipts', d),
    update: (id: number, d: Record<string, any>) => api.put(`/legacy-erp/gl-receipts/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/gl-receipts/${id}`),
    listItems: (id: number) => api.get(`/legacy-erp/gl-receipts/${id}/items`),
    createItem: (id: number, d: Record<string, any>) => api.post(`/legacy-erp/gl-receipts/${id}/items`, d),
    updateItem: (id: number, itemId: number, d: Record<string, any>) => api.put(`/legacy-erp/gl-receipts/${id}/items/${itemId}`, d),
    removeItem: (id: number, itemId: number) => api.delete(`/legacy-erp/gl-receipts/${id}/items/${itemId}`),
    /** Draft → posted (validated, then locked). gl-receipt.service.ts post(). */
    post: (id: number) => api.post(`/legacy-erp/gl-receipts/${id}/post`, {}),
    /** Posted manual voucher → reversing voucher. */
    reverse: (id: number) => api.post(`/legacy-erp/gl-receipts/${id}/reverse`, {}),
    /** Party of a draft line on a Supplier/Customer GL Account ({ currentAccountId: null } clears). */
    setItemParty: (id: number, itemId: number, d: { currentAccountId: number | null; role?: "supplier" | "customer" | null }) =>
      api.put(`/legacy-erp/gl-receipts/${id}/items/${itemId}/party`, d),
    listAttachments: (id: number, kind: "document" | "picture") => api.get(`/legacy-erp/gl-receipts/${id}/attachments?kind=${kind}`),
    uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`/legacy-erp/gl-receipts/${id}/attachments`, d),
    removeAttachment: (id: number, attId: number) => api.delete(`/legacy-erp/gl-receipts/${id}/attachments/${attId}`),
    attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}/legacy-erp/gl-receipts/${id}/attachments/${attId}/content`,
  },
  // Bank Receipts (bank-receipt.controller.ts — legacy FI_BankReceipt / FI_BankReceiptItem /
  // FI_BankReceiptAttachment). No post / approve / reverse.
  bankReceipts: {
    list: (search?: string, filters: { receiptType?: number | null; dateFrom?: string; dateTo?: string } = {}, paging?: PageRequest) => {
      const q = new URLSearchParams();
      if (search) q.set('search', search);
      if (filters.receiptType) q.set('receiptType', String(filters.receiptType));
      if (filters.dateFrom) q.set('dateFrom', filters.dateFrom);
      if (filters.dateTo) q.set('dateTo', filters.dateTo);
      const qs = q.toString();
      return api.get(withPaging(`/legacy-erp/bank-receipts${qs ? `?${qs}` : ''}`, paging));
    },
    types: () => api.get(`/legacy-erp/bank-receipts/types`),
    get: (id: number) => api.get(`/legacy-erp/bank-receipts/${id}`),
    getByReceiptNo: (receiptType: number, receiptNo: string) => api.get(`/legacy-erp/bank-receipts/by-receipt-no/${receiptType}/${encodeURIComponent(receiptNo)}`),
    previewNextReceiptNo: (receiptType: number) => api.get(`/legacy-erp/bank-receipts/next-receipt-no?receiptType=${receiptType}`),
    bankAccounts: (search?: string, id?: number) => {
      const q = new URLSearchParams();
      if (search) q.set('search', search);
      if (id) q.set('id', String(id));
      const qs = q.toString();
      return api.get(`/legacy-erp/bank-receipts/bank-accounts${qs ? `?${qs}` : ''}`);
    },
    create: (d: Record<string, any>) => api.post('/legacy-erp/bank-receipts', d),
    update: (id: number, d: Record<string, any>) => api.put(`/legacy-erp/bank-receipts/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/bank-receipts/${id}`),
    listItems: (id: number) => api.get(`/legacy-erp/bank-receipts/${id}/items`),
    createItem: (id: number, d: Record<string, any>) => api.post(`/legacy-erp/bank-receipts/${id}/items`, d),
    updateItem: (id: number, itemId: number, d: Record<string, any>) => api.put(`/legacy-erp/bank-receipts/${id}/items/${itemId}`, d),
    removeItem: (id: number, itemId: number) => api.delete(`/legacy-erp/bank-receipts/${id}/items/${itemId}`),
    // Approval (shared ApprovalService) and General Ledger posting (type 4 Bank Payment only).
    approve: (id: number, remarks?: string) => api.post(`/legacy-erp/bank-receipts/${id}/approve`, { remarks }),
    unapprove: (id: number) => api.post(`/legacy-erp/bank-receipts/${id}/unapprove`, {}),
    submitForApproval: (id: number) => api.post(`/legacy-erp/bank-receipts/${id}/submit-for-approval`, {}),
    approvalStatus: (id: number) => api.get(`/legacy-erp/bank-receipts/${id}/approval-status`),
    postingPreview: (id: number) => api.get(`/legacy-erp/bank-receipts/${id}/posting-preview`),
    post: (id: number) => api.post(`/legacy-erp/bank-receipts/${id}/post`, {}),
    reverse: (id: number) => api.post(`/legacy-erp/bank-receipts/${id}/reverse`, {}),
    listAttachments: (id: number, kind: "document" | "picture") => api.get(`/legacy-erp/bank-receipts/${id}/attachments?kind=${kind}`),
    uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`/legacy-erp/bank-receipts/${id}/attachments`, d),
    removeAttachment: (id: number, attId: number) => api.delete(`/legacy-erp/bank-receipts/${id}/attachments/${attId}`),
    attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}/legacy-erp/bank-receipts/${id}/attachments/${attId}/content`,
  },
  // Current Account Receipts (current-account-receipt.controller.ts — legacy FI_Receipt / FI_ReceiptItem /
  // FI_ReceiptAttachment, every configured receipt type). No post / approve / reverse.
  currentAccountReceipts: {
    list: (search?: string, filters: { receiptType?: number | null; dateFrom?: string; dateTo?: string } = {}, paging?: PageRequest) => {
      const q = new URLSearchParams();
      if (search) q.set('search', search);
      if (filters.receiptType) q.set('receiptType', String(filters.receiptType));
      if (filters.dateFrom) q.set('dateFrom', filters.dateFrom);
      if (filters.dateTo) q.set('dateTo', filters.dateTo);
      const qs = q.toString();
      return api.get(withPaging(`/legacy-erp/current-account-receipts${qs ? `?${qs}` : ''}`, paging));
    },
    types: () => api.get(`/legacy-erp/current-account-receipts/types`),
    get: (id: number) => api.get(`/legacy-erp/current-account-receipts/${id}`),
    getByReceiptNo: (receiptType: number, receiptNo: string) => api.get(`/legacy-erp/current-account-receipts/by-receipt-no/${receiptType}/${encodeURIComponent(receiptNo)}`),
    previewNextReceiptNo: (receiptType: number) => api.get(`/legacy-erp/current-account-receipts/next-receipt-no?receiptType=${receiptType}`),
    paymentCards: () => api.get(`/legacy-erp/current-account-receipts/payment-cards`),
    /** Posted subledger balance of a current account; { available: false } until the subledger is installed. */
    accountBalance: (currentAccountId: number) => api.get(`/legacy-erp/current-account-receipts/account-balance/${currentAccountId}`),
    create: (d: Record<string, any>) => api.post('/legacy-erp/current-account-receipts', d),
    update: (id: number, d: Record<string, any>) => api.put(`/legacy-erp/current-account-receipts/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/current-account-receipts/${id}`),
    listItems: (id: number) => api.get(`/legacy-erp/current-account-receipts/${id}/items`),
    createItem: (id: number, d: Record<string, any>) => api.post(`/legacy-erp/current-account-receipts/${id}/items`, d),
    updateItem: (id: number, itemId: number, d: Record<string, any>) => api.put(`/legacy-erp/current-account-receipts/${id}/items/${itemId}`, d),
    removeItem: (id: number, itemId: number) => api.delete(`/legacy-erp/current-account-receipts/${id}/items/${itemId}`),
    listAttachments: (id: number, kind: "document" | "picture") => api.get(`/legacy-erp/current-account-receipts/${id}/attachments?kind=${kind}`),
    uploadAttachment: (id: number, d: { kind: "document" | "picture"; fileName: string; dataUrl: string }) => api.post(`/legacy-erp/current-account-receipts/${id}/attachments`, d),
    removeAttachment: (id: number, attId: number) => api.delete(`/legacy-erp/current-account-receipts/${id}/attachments/${attId}`),
    attachmentContentUrl: (id: number, attId: number) => `${process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || 'http://localhost:4000/api/v1'}/legacy-erp/current-account-receipts/${id}/attachments/${attId}/content`,
  },
  // Bank Cards / Bank Account Cards (bank-card.controller.ts — legacy FI_Bank / FI_BankAccount masters).
  bankCards: {
    list: (search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/bank-cards${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/bank-cards/${id}`),
    getByCode: (code: string) => api.get(`/legacy-erp/bank-cards/by-code/${encodeURIComponent(code)}`),
    create: (d: Record<string, any>) => api.post('/legacy-erp/bank-cards', d),
    update: (id: number, d: Record<string, any>) => api.put(`/legacy-erp/bank-cards/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/bank-cards/${id}`),
    forexBreakdown: (id: number, q: { type?: number | null; yearBased?: boolean } = {}) =>
      api.get(`/legacy-erp/bank-cards/${id}/forex-breakdown?${new URLSearchParams({ ...(q.type ? { type: String(q.type) } : {}), ...(q.yearBased ? { yearBased: '1' } : {}) })}`),
    /** Shared reference pickers: main-bank / district / town / street (parentId = city / district / town). */
    refs: (kind: "main-bank" | "district" | "town" | "street", search?: string, parentId?: number | null) =>
      api.get(`/legacy-erp/bank-cards/refs/${kind}?${new URLSearchParams({ ...(search ? { search } : {}), ...(parentId ? { parentId: String(parentId) } : {}) })}`),
  },
  // Resource Cards — the legacy resource master (MA_Resource): list, card, Work Days, Attributes, pickers.
  resourceCards: {
    list: (search?: string, paging?: PageRequest, filters: { type?: number | string; inUse?: boolean } = {}) =>
      api.get(withPaging(`/legacy-erp/resource-cards?${new URLSearchParams({ ...(search ? { search } : {}), ...(filters.type ? { type: String(filters.type) } : {}), ...(filters.inUse ? { inUse: "1" } : {}) })}`, paging)),
    get: (id: number) => api.get(`/legacy-erp/resource-cards/${id}`),
    getByCode: (code: string) => api.get(`/legacy-erp/resource-cards/by-code/${encodeURIComponent(code)}`),
    create: (d: Record<string, any>) => api.post("/legacy-erp/resource-cards", d),
    update: (id: number, d: Record<string, any>) => api.put(`/legacy-erp/resource-cards/${id}`, d),
    updateWorkDays: (id: number, d: Record<string, any>) => api.put(`/legacy-erp/resource-cards/${id}/work-days`, d),
    attributes: (id: number) => api.get(`/legacy-erp/resource-cards/${id}/attributes`),
    updateAttributes: (id: number, list: Array<{ attributeSetId: number; attributeSetItemId: number | null }>) => api.put(`/legacy-erp/resource-cards/${id}/attributes`, list),
    delete: (id: number) => api.delete(`/legacy-erp/resource-cards/${id}`),
    /** Pickers: the caller's company's live records. */
    refs: (kind: "employee-card" | "department-card" | "employee" | "department" | "workplace" | "address" | "vehicle" | "resource", search?: string) =>
      api.get(`/legacy-erp/resource-cards/refs/${kind}${search ? `?search=${encodeURIComponent(search)}` : ""}`),
  },
  bankAccountCards: {
    list: (search?: string, bankId?: number | null, paging?: PageRequest) => {
      const q = new URLSearchParams();
      if (search) q.set('search', search);
      if (bankId) q.set('bankId', String(bankId));
      const qs = q.toString();
      return api.get(withPaging(`/legacy-erp/bank-account-cards${qs ? `?${qs}` : ''}`, paging));
    },
    get: (id: number) => api.get(`/legacy-erp/bank-account-cards/${id}`),
    getByCode: (code: string) => api.get(`/legacy-erp/bank-account-cards/by-code/${encodeURIComponent(code)}`),
    create: (d: Record<string, any>) => api.post('/legacy-erp/bank-account-cards', d),
    update: (id: number, d: Record<string, any>) => api.put(`/legacy-erp/bank-account-cards/${id}`, d),
    delete: (id: number) => api.delete(`/legacy-erp/bank-account-cards/${id}`),
    /** { typesConfirmed, rows } — one row per confirmed account type plus any stored ones. */
    integration: (id: number) => api.get(`/legacy-erp/bank-account-cards/${id}/integration`),
    /** Sets one account type's GL account / cost center / In Use (inserted on first save). */
    updateIntegration: (id: number, typeNo: number, d: { glAccountId?: number | null; costCenterId?: number | null; inUse?: boolean }) =>
      api.put(`/legacy-erp/bank-account-cards/${id}/integration/${typeNo}`, d),
    totalsMeta: (id: number) => api.get(`/legacy-erp/bank-account-cards/${id}/totals-meta`),
    // Monthly tab: years / Account Types / GL accounts of the Integration mapping (posted GL, as the Account Card).
    monthlyMeta: (id: number) => api.get(`/legacy-erp/bank-account-cards/${id}/monthly-meta`),
    status: (id: number, q: { year?: number | null; forexId?: number | null } = {}) =>
      api.get(`/legacy-erp/bank-account-cards/${id}/status?${new URLSearchParams({ ...(q.year ? { year: String(q.year) } : {}), ...(q.forexId ? { forexId: String(q.forexId) } : {}) })}`),
    /** One year (required) per month and forex. */
    monthly: (id: number, q: { year: number; type?: number | null }) =>
      api.get(`/legacy-erp/bank-account-cards/${id}/monthly?${new URLSearchParams({ ...(q.year ? { year: String(q.year) } : {}), ...(q.type ? { type: String(q.type) } : {}) })}`),
    forexBreakdown: (id: number, q: { type?: number | null; yearBased?: boolean } = {}) =>
      api.get(`/legacy-erp/bank-account-cards/${id}/forex-breakdown?${new URLSearchParams({ ...(q.type ? { type: String(q.type) } : {}), ...(q.yearBased ? { yearBased: '1' } : {}) })}`),
  },
  // Read-only accounting views (accounting.controller.ts): GL balances from POSTED vouchers only
  // (gl-balance.service.ts), the supplier/customer ledger (party-ledger.service.ts), reconciliation.
  accounting: {
    status: () => api.get(`/legacy-erp/accounting/status`),
    trialBalance: (q: { from?: string; to?: string } = {}) => api.get(`/legacy-erp/accounting/trial-balance${dateQuery(q)}`),
    accountLedger: (accountId: number, q: { from?: string; to?: string } = {}) => api.get(`/legacy-erp/accounting/account-ledger/${accountId}${dateQuery(q)}`),
    partyStatement: (currentAccountId: number, q: { from?: string; to?: string } = {}) => api.get(`/legacy-erp/accounting/party-statement/${currentAccountId}${dateQuery(q)}`),
    reconciliation: (q: { from?: string; to?: string } = {}) => api.get(`/legacy-erp/accounting/reconciliation${dateQuery(q)}`),
  },
  lookupParameters: (group: "style-group" | "brand" | "style-department", search?: string) =>
    api.get(`/legacy-erp/lookup/parameters/${group}${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  // Order Manufacturing Entry (order-manufacturing.service.ts) — main read model, the shared
  // Manufacturing IN/OUT/Sent (Repair)/Received (Repair) child-screen entries, and Price Contract.
  orderManufacturing: {
    // The Process dropdown's options: the Work Order's Route processes (restricted), or every process.
    processes: (workOrderId: number): Promise<{
      restricted: boolean; reason: 'no-route' | 'no-route-processes' | null;
      route: { id: string; code: string; name: string } | null;
      /** Selectable legacy processes (MA_Process) — the Route's linked ones, or every one without a Route. */
      processes: { id: number; code: string | null; name: string | null }[];
      /** Every active process of the Route, in route order, with its linked legacy process or the problem. */
      routeProcesses: { routeProcess: { id: string; code: string; name: string }; legacy: { id: number; code: string | null; name: string | null } | null; problem: 'not-linked' | 'linked-process-missing' | null }[];
      diagnostics: string[];
    }> => api.get(`/legacy-erp/order-manufacturing/processes?workOrderId=${workOrderId}`),
    context: (workOrderId: number, processId?: number | null) =>
      api.get(`/legacy-erp/order-manufacturing/context?workOrderId=${workOrderId}${processId ? `&processId=${processId}` : ""}`),
    getEntries: (workOrderId: number, processId: number, color: string, mode: string) =>
      api.get(`/legacy-erp/order-manufacturing/entries?workOrderId=${workOrderId}&processId=${processId}&color=${encodeURIComponent(color)}&mode=${encodeURIComponent(mode)}`),
    saveEntries: (body: { workOrderId: number; processId: number; color: string; mode: string; rows: Record<string, any>[]; deletedIds?: number[] }) =>
      api.put(`/legacy-erp/order-manufacturing/entries`, body),
    listPriceContracts: (workOrderId: number) => api.get(`/legacy-erp/order-manufacturing/price-contracts?workOrderId=${workOrderId}`),
    savePriceContracts: (body: { workOrderId: number; rows: Record<string, any>[]; deletedIds?: number[] }) =>
      api.put(`/legacy-erp/order-manufacturing/price-contracts`, body),
  },
  lookupTable: (
    key: "category" | "group" | "mark" | "model" | "variant-type" | "tax" | "withholding-type" | "warehouse"
      | "fabric" | "process" | "finish-gsm" | "dye-type" | "composition" | "forex" | "unit"
      | "service" | "manufacturing-order" | "size-parameter" | "city" | "state" | "country"
      | "cash" | "cost-center" | "subcontract-type" | "subcontract-receipt"
      | "employee" | "certification" | "initial-cost" | "project" | "gl-account",
    search?: string,
  ) => api.get(`/legacy-erp/lookup/tables/${key}${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  // Resolve one stored FK id back to its display Code/Name — for loading an EXISTING record
  // (e.g. Work Order Detail tab) where lookupTable() above only supports typeahead search.
  lookupTableGet: (key: string, id: number) => api.get(`/legacy-erp/lookup/tables/${key}/${id}`),
  // Purchase Order per-line Unit dropdown, scoped to the selected Item's own configured units
  // (IM_ItemUnitItemSize) — not the flat cross-item `unit` lookup above.
  lookupItemUnits: (inventoryId: number) => api.get(`/legacy-erp/lookup/tables/item-units/${inventoryId}`),
  // Read-only "Receipt & Master Data" unified grid (see unified-grid.service.ts) — every
  // write action from that screen still calls the tables above (inventoryReceipts/accounts/
  // warehouses/masterLookup/accounts.removeTabRow), never this.
  unifiedGrid: {
    meta: () => api.get(`/legacy-erp/unified-grid/meta`),
    list: (key: string, search?: string, paging?: PageRequest) => api.get(withPaging(`/legacy-erp/unified-grid/${key}${search ? `?search=${encodeURIComponent(search)}` : ''}`, paging)),
  },
  // "Customize Worklist" — shared by Receipt & Master Data, Financial Receipt & Master Data,
  // and every per-entity list screen. See worklist-fields.service.ts / worklist-rows.service.ts.
  // No write path; persistence goes through settingsApi.updateCurrentSettings
  // (tablePreferences.<screen>Worklists, one key per screen).
  worklistFields: {
    // `primary` is optional and scopes the returned sources to one screen's own source(s) (see
    // ALLOWED_SOURCES_BY_PRIMARY in worklist-fields.service.ts). Omitted by Receipt & Master
    // Data / Financial Receipt & Master Data, which intentionally see every source.
    list: (primary?: string) => api.get(`/legacy-erp/worklist-fields${primary ? `?primary=${encodeURIComponent(primary)}` : ''}`),
    // Server-side relational resolution: primaryTable stays the sole row-identity/search source
    // (unchanged priority), fields are resolved against it via real FK relationships only.
    resolve: (primaryTable: string, fields: { source: string; key: string }[], search?: string, paging?: PageRequest) =>
      api.post(withPaging(`/legacy-erp/worklist-fields/resolve`, paging), { primaryTable, fields, search }),
  },
};

// Centralized General Settings -> Approval Configuration framework. screenKey values are
// Legacy ERP MenuItem.href strings (the existing screen/module registry) — they already
// contain "/" and often their own "?query=", so they travel in the body/query string rather
// than as URL path segments. See nexuscore-backend/src/modules/approval/.
export const approvalConfigApi = {
  list: () => api.get('/general-settings/approval-configurations'),
  update: (d: { screenKey: string; approvalRequired?: boolean; approvalLevel?: number; isActive?: boolean; selfApprovalAllowed?: boolean }) =>
    api.put('/general-settings/approval-configurations', d),
};

// Centralized Settings -> Screen Parameters — same "screenKey travels as a query string, never a
// path segment" reasoning as approvalConfigApi above (a screen key is a MenuItem.href, which
// already contains "/" and often its own "?query="). See
// nexuscore-backend/src/modules/general-settings/.
export const screenParametersApi = {
  // Admin management list — every parameter for one screen, active or not.
  list: (screenKey: string) => api.get(`/general-settings/screen-parameters?screenKey=${encodeURIComponent(screenKey)}`),
  // The dynamic API: active parameters only, for any screen to consume by its own screenKey.
  listActive: (screenKey: string) => api.get(`/general-settings/screen-parameters/active?screenKey=${encodeURIComponent(screenKey)}`),
  create: (d: { screenKey: string; paramKey: string; name: string; description?: string; type: string; value?: string | null; options?: string[]; isActive?: boolean }) =>
    api.post('/general-settings/screen-parameters', d),
  update: (id: string, d: Partial<{ name: string; description: string | null; type: string; value: string | null; options: string[]; isActive: boolean }>) =>
    api.put(`/general-settings/screen-parameters/${id}`, d),
  delete: (id: string) => api.delete(`/general-settings/screen-parameters/${id}`),
};

export const approvalApi = {
  submit: (screenKey: string, transactionId: string | number) => api.post('/approval/submit', { screenKey, transactionId }),
  approve: (screenKey: string, transactionId: string | number, remarks?: string) => api.post('/approval/approve', { screenKey, transactionId, remarks }),
  reject: (screenKey: string, transactionId: string | number, remarks: string) => api.post('/approval/reject', { screenKey, transactionId, remarks }),
  pending: (screenKey?: string) => api.get(`/approval/pending${screenKey ? `?screenKey=${encodeURIComponent(screenKey)}` : ''}`),
  history: (screenKey: string, transactionId: string | number) =>
    api.get(`/approval/history?screenKey=${encodeURIComponent(screenKey)}&transactionId=${encodeURIComponent(String(transactionId))}`),
  status: (screenKey: string, transactionId: string | number) =>
    api.get(`/approval/status?screenKey=${encodeURIComponent(screenKey)}&transactionId=${encodeURIComponent(String(transactionId))}`),
};

// Audit / Log Tracking — company scope is always resolved server-side from the caller's own
// token (see audit.controller.ts's own comment); every filter here is optional and purely
// narrows within that scope.
export interface AuditLogFilters {
  from?: string;
  to?: string;
  userId?: string;
  module?: string;
  screenKey?: string;
  action?: string;
  entityType?: string;
  documentNo?: string;
  entityId?: string;
  correlationId?: string;
  skip?: number;
  take?: number;
  sortDir?: 'asc' | 'desc';
}

export interface AuditLogRow {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  changedBy: string;
  companyId: string | null;
  screenKey: string | null;
  moduleName: string | null;
  menuTitle: string | null;
  documentNo: string | null;
  parentEntityType: string | null;
  parentEntityId: string | null;
  parentDocumentNo: string | null;
  correlationId: string | null;
  ipAddress: string | null;
  oldValues: unknown;
  newValues: unknown;
  createdAt: string;
  user: { name: string | null; email: string | null } | null;
}

export const auditApi = {
  list: (filters?: AuditLogFilters) => {
    const qs = new URLSearchParams();
    if (filters) {
      for (const [k, v] of Object.entries(filters)) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      }
    }
    const suffix = qs.toString();
    return api.get<{ rows: AuditLogRow[]; total: number; skip: number; take: number }>(`/audit/logs${suffix ? `?${suffix}` : ''}`);
  },
  getById: (id: string) => api.get<AuditLogRow>(`/audit/logs/${id}`),
  listModules: () => api.get<string[]>('/audit/logs/filters/modules'),
  listActions: () => api.get<string[]>('/audit/logs/filters/actions'),
  listEntityTypes: () => api.get<string[]>('/audit/logs/filters/entity-types'),
};

// Dashboard "Recent Activity" — newest real records (AuditLog events + Finance payments/sales
// orders), merged and limited server-side (dashboard.service.ts).
export interface RecentActivityItem {
  id: string;
  kind: 'sale' | 'purchase' | 'payment' | 'receipt' | 'item' | 'stock' | 'other';
  label: string;
  documentNo: string | null;
  action: string;
  amount: number | null;
  currency: string | null;
  party: string | null;
  partyPrefix: 'from' | 'to' | null;
  userName: string | null;
  occurredAt: string;
}

// Dashboard "Recent Transactions" — latest real Sales Orders / Purchase Orders / Payments /
// Financial + inventory Receipts, filtered by type and limited server-side (dashboard.service.ts).
export type RecentTransactionType = 'sale' | 'purchase' | 'payment' | 'receipt';
export interface RecentTransaction {
  id: string;
  type: RecentTransactionType;
  subtype: string | null;
  recordId: string;
  reference: string | null;
  party: string | null;
  date: string | null;
  amount: number | null;
  currency: string | null;
  status: string | null;
  // Inventory receipts only: selects that receipt type's View screen and display label.
  receiptType?: number;
  subcontractType?: string | null;
}

// Dashboard order KPIs — Work Orders counted server-side for one date range (dashboard.service.ts).
export interface OrderKpiCounts { total: number; running: number; completed: number; pending: number; cancelled: number }
export interface OrderKpisResponse {
  from: string; to: string; previousFrom: string; previousTo: string;
  current: OrderKpiCounts;
  previous: OrderKpiCounts;
  delayed: number;
  spark: Record<keyof OrderKpiCounts, number[]>;
}

// Total Purchases card (dashboard.service.ts purchaseKpi): NET = booked purchase invoices − booked
// purchase return invoices in the range. Amounts are exact decimal strings in the base currency (PKR).
export interface PurchaseKpiResponse {
  from: string; to: string; previousFrom: string; previousTo: string;
  total: string; purchasesTotal: string; returnsTotal: string;
  count: number; returnCount: number;
  previousTotal: string; previousCount: number;
  spark: string[];
}

// Inventory Value card (dashboard.service.ts inventoryValue): the current stock value. Items with stock
// but no priced receipt are counted in unpricedItems and NOT included in value.
export interface InventoryValueResponse {
  value: string; valuedItems: number; unpricedItems: number; negativeStockItems: number; asOf: string;
}

export const dashboardApi = {
  recentActivity: (take = 8) => api.get<RecentActivityItem[]>(`/dashboard/recent-activity?take=${take}`),
  purchaseKpi: (from: Date, to: Date) =>
    api.get<PurchaseKpiResponse>(`/dashboard/purchase-kpi?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`),
  inventoryValue: () => api.get<InventoryValueResponse>("/dashboard/inventory-value"),
  // from/to are exact instants: the caller's local start of the first day / end of the last day.
  orderKpis: (from: Date, to: Date) =>
    api.get<OrderKpisResponse>(`/dashboard/order-kpis?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`),
  recentTransactions: (type: RecentTransactionType | 'all' = 'all', take = 8) =>
    api.get<RecentTransaction[]>(`/dashboard/recent-transactions?type=${type}&take=${take}`),
};

// Recipe Usage ("Where Used") — one shared endpoint behind Fabric/Yarn/Trim/Inventory Cards' own
// "Recipe Usage Information" right-click action (see recipe-usage.service.ts's own header
// comment). Server-side filtered/paginated, same {rows,total,skip,take} shape as auditApi.list.
export type RecipeUsageType = 'Style' | 'Sample' | 'Order' | 'Fabric';

export interface RecipeUsageRow {
  type: RecipeUsageType;
  code: string | null;
  name: string | null;
  documentNo: string | null;
  sourceId: string;
  quantity: number | null;
}

export interface RecipeUsageFilters {
  inventoryId: number;
  search?: string;
  type?: RecipeUsageType;
  skip?: number;
  take?: number;
}

export const recipeUsageApi = {
  list: (filters: RecipeUsageFilters) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    return api.get<{ rows: RecipeUsageRow[]; total: number; skip: number; take: number }>(`/legacy-erp/recipe-usage?${qs.toString()}`);
  },
};

// BPM helpers
export const bpmApi = {
  getTasks: (params?: Record<string, string>) => {
    const qs = params ? '?' + new URLSearchParams(params).toString() : '';
    return api.get(`/bpm/tasks${qs}`);
  },
  getTask: (id: string) => api.get(`/bpm/tasks/${id}`),
  moveStage: (id: string, toStageId: string, comment?: string) =>
    api.patch(`/bpm/tasks/${id}/move-stage`, { toStageId, comment }),
  assignTask: (id: string, assignedTo: string) =>
    api.post(`/bpm/tasks/${id}/assign`, { assignedTo }),
  getProcesses: () => api.get('/bpm/processes'),
};

// ─── Report Builder (user-defined reports) ─────────────────────────────────────

export type ReportFieldType = 'string' | 'number' | 'date' | 'boolean';
/** A document section's column type: a field type, or 'image' — a stored picture (e.g. Style Picture). */
export type ReportSectionColumnType = ReportFieldType | 'image';
export interface ReportSourceField {
  key: string; label: string; group: string; type: ReportFieldType; filterable: boolean; sortable: boolean;
  /** Database table sources only: the physical table / column the field reads, and how it is linked. */
  table?: string; column?: string | null; relation?: 'base' | 'to-one' | 'to-many';
  /** Only these filter operators (default: every operator of the field's type). */
  operators?: string[];
  /** The filter value is picked with this Legacy ERP master lookup (its id is the value). */
  lookup?: { masterKey: string; lookupPath?: string; multiple?: boolean };
  /** The filter value is one of these choices (shown as a list); the first is the default when left blank. */
  options?: { value: string; label: string }[];
  /** Document sources: the field is a printed section, chosen as a column. */
  section?: boolean;
  /** A section's own printable columns (configured per report as ReportColumnDef.sectionColumns). */
  sectionColumns?: ReportSectionColumnDef[];
}
/** A column a document section can print. labelEditable false = its heading comes from the data. */
export interface ReportSectionColumnDef { key: string; label: string; type: ReportSectionColumnType; labelEditable?: boolean; defaultVisible: boolean }
/** One section column's saved settings. width = characters (blank = automatic). */
export interface ReportSectionColumnConfig { key: string; label?: string; width?: number; align?: 'left' | 'center' | 'right'; decimals?: number; hidden?: boolean }
export interface ReportSourceInfo {
  key: string; label: string; description: string; fields: ReportSourceField[];
  /** Picker heading ("Ready-made Sources", "Inventory (IM)", ...). */
  group?: string;
  /** A database table discovered from the schema: its fields are loaded with sourceFields(). */
  dynamic?: boolean;
  table?: string;
  /** One record printed as several sections (e.g. the Work Order Order Form). */
  document?: boolean;
}
/** A table's fields in a database table source, with the FK link that leads to it. */
export interface ReportFieldGroup {
  /** Relationship path of the group ('' = the base table); pass to sourceFields() to load further. */
  id: string;
  label: string;
  table: string;
  relation: 'base' | 'to-one' | 'to-many';
  depth: number;
  via: string | null;
  fields: ReportSourceField[];
  expandable: boolean;
}
export interface ReportCapabilities { view: boolean; create: boolean; update: boolean; delete: boolean; export: boolean }
export interface ReportCatalog {
  module: { key: string; label: string };
  sources: ReportSourceInfo[];
  /** Set when the database tables could not be listed (ready-made sources still are). */
  tableSourcesError?: string | null;
  operators: Record<ReportFieldType, string[]>;
  capabilities: ReportCapabilities;
  maxRows: number;
}
export interface ReportColumnDef {
  field: string; label?: string; total?: boolean;
  /** Document sections: the section's own columns, in order (absent = the section's default columns). */
  sectionColumns?: ReportSectionColumnConfig[];
}
export interface ReportFilterDef { id: string; field: string; operator: string; value?: string; value2?: string; prompt?: boolean }
export interface ReportSortDef { field: string; direction: 'asc' | 'desc' }
export interface ReportDefinitionInput {
  name: string;
  description?: string | null;
  dataSource: string;
  columns: ReportColumnDef[];
  filters: ReportFilterDef[];
  sorting: ReportSortDef[];
}
export interface ReportDefinition extends ReportDefinitionInput {
  id: string;
  module: string;
  menuItemId: string | null;
  createdAt: string;
  updatedAt: string;
}
export type ReportParams = Record<string, { value?: string; value2?: string }>;
export interface ReportResult {
  report: { id: string | null; name: string; description: string | null; source: string };
  columns: { key: string; label: string; type: ReportFieldType; total: boolean }[];
  rows: Record<string, any>[];
  totals: Record<string, number>;
  rowCount: number;
  truncated: boolean;
  appliedFilters: string[];
  generatedAt: string;
  /** Document reports: the printed sections. */
  sections?: ReportSection[];
  /** Why there is nothing to show yet (e.g. no Work Order chosen). */
  notice?: string | null;
  /** Document reports: how the document prints around its sections. */
  document?: { showTitle: boolean; title?: string; companyAddress: string | null; showSectionTitles?: boolean };
}
/** One section of a document report: label / value fields (with picture and stamps) or a table. */
export interface ReportSection {
  key: string;
  title: string;
  /** 'signatures' = blank signing lines, one per row label. */
  /** 'inline' = label: value pairs on one line (a Work Order's header above its table). */
  layout: 'fields' | 'table' | 'signatures' | 'inline';
  columns: { key: string; label: string; type: ReportSectionColumnType; total: boolean; width?: number | null; align?: 'left' | 'center' | 'right' | null; decimals?: number | null }[];
  rows: Record<string, any>[];
  footerRows: Record<string, any>[];
  note: string | null;
  emptyText: string;
  /** 'fields' layout: whether the record has a picture panel (Order Form header). */
  picture?: boolean;
  imageUrl?: string | null;
  badges?: string[];
}
export type ReportExportFormat = 'csv' | 'xlsx' | 'pdf';

/** Downloads a POST response as a file (the export endpoint returns the file, not JSON). */
async function downloadFile(path: string, body: unknown, fallbackName: string) {
  const token = typeof window !== 'undefined' ? localStorage.getItem('auth_token') : null;
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'Export failed' }));
    throw new Error(err.message || 'Export failed');
  }
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const plain = /filename="([^"]+)"/i.exec(disposition)?.[1];
  const fileName = encoded ? decodeURIComponent(encoded) : plain || fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Opens a POST file response (a report's PDF export) in a new browser tab, to print or save it.
 *  The tab is opened before the request (still inside the click), so pop-up blockers allow it. */
async function openFileInTab(path: string, body: unknown) {
  const tab = window.open('', '_blank');
  if (!tab) throw new Error('The print tab was blocked — allow pop-ups for this site and try again.');
  tab.document.write('<!doctype html><title>Preparing…</title><p style="font:14px Arial;padding:16px">Preparing the PDF…</p>');
  const token = localStorage.getItem('auth_token');
  try {
    const res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Could not create the PDF' }));
      throw new Error(err.message || 'Could not create the PDF');
    }
    tab.location.href = URL.createObjectURL(await res.blob());
  } catch (e) {
    tab.close();
    throw e;
  }
}

/** Modules with user-defined reports, and where their report screens live. */
export type ReportModuleKey = 'plm' | 'legacy-erp' | 'docket';
export const REPORT_MODULE_UI: Record<ReportModuleKey, { label: string; basePath: string }> = {
  plm: { label: 'PLM', basePath: '/plm/reports' },
  'legacy-erp': { label: 'Legacy ERP', basePath: '/legacy-erp/reports' },
  docket: { label: 'Docket Management', basePath: '/dockets/reports' },
};

/** The Work Order Order Form document source (backend reports/work-order-order-form.report.ts):
 *  its data source key and the filter field that takes the Work Order's id. */
export const ORDER_FORM_REPORT = { dataSource: 'work-order-order-form', workOrderField: 'workOrderId' } as const;
/** The Work Order Order Summary document report (backend reports/work-order-summary.report.ts). */
export const ORDER_SUMMARY_REPORT = { dataSource: 'work-order-summary', workOrderField: 'workOrderId', reportName: 'Order Summary' } as const;
/** The Inward Gate Pass document source (backend reports/inward-gate-pass.report.ts). */
export const GATE_PASS_REPORT = { dataSource: 'inward-gate-pass', receiptField: 'receiptId' } as const;
/** The Outward Gate Pass document source (backend reports/outward-gate-pass.report.ts). */
export const OUTWARD_GATE_PASS_REPORT = { dataSource: 'outward-gate-pass', receiptField: 'receiptId' } as const;
/** One Costing Sheet as the Initial Cost picker lists it (backend CostingService.lookup). */
export interface CostingSheetOption {
  id: string; costingNo: string; costingDate: string | null; styleCode: string | null; styleName: string | null;
  accountName: string | null; brand: string | null; isLocked: boolean;
}
/** "001231 · SC-2026-8609 · Buyer" — how a Costing Sheet reads in a field. */
export const costingSheetLabel = (c: Pick<CostingSheetOption, 'costingNo' | 'styleCode' | 'accountName'>) =>
  [c.costingNo, c.styleCode, c.accountName].filter((x) => x && String(x).trim()).join(' · ');
/** The PLM Costing Form document source (backend reports/costing-form.report.ts): runs by Costing No. */
export const COSTING_FORM_REPORT = { dataSource: 'costing-form', sheetField: 'costingNo', reportName: 'Costing Form' } as const;
/** The Yarn Requirement document source (backend reports/yarn-requirement.report.ts). */
export const YARN_REPORT = { dataSource: 'yarn-requirement-report', workOrdersField: 'workOrderIds' } as const;
/** The Yarn / Fabric / Trim cumulative requirement sources (same filters and layout), with their standard report names. */
export const MATERIAL_REPORTS = {
  yarn: { dataSource: 'yarn-requirement-report', reportName: 'Yarn Requirement Report', label: 'Yarn Requirement' },
  fabric: { dataSource: 'fabric-requirement-report', reportName: 'Fabric Cumulative Report', label: 'Fabric Requirement' },
  trim: { dataSource: 'trim-requirement-report', reportName: 'Trim Cumulative Report', label: 'Trim Requirement' },
} as const;
export type MaterialReportKey = keyof typeof MATERIAL_REPORTS;

/** Report Builder API of one module (/report-builder/<module>/...). */
export function reportBuilderApiFor(module: ReportModuleKey) {
  const base = `/report-builder/${module}`;
  return {
    catalog: () => api.get<ReportCatalog>(`${base}/catalog`),
    list: () => api.get<ReportDefinition[]>(`${base}/reports`),
    get: (id: string) => api.get<ReportDefinition>(`${base}/reports/${id}`),
    create: (dto: ReportDefinitionInput) => api.post<ReportDefinition>(`${base}/reports`, dto),
    update: (id: string, dto: ReportDefinitionInput) => api.patch<ReportDefinition>(`${base}/reports/${id}`, dto),
    remove: (id: string) => api.delete(`${base}/reports/${id}`),
    run: (id: string, params: ReportParams = {}) => api.post<ReportResult>(`${base}/reports/${id}/run`, { params }),
    preview: (definition: ReportDefinitionInput, params: ReportParams = {}) =>
      api.post<ReportResult>(`${base}/preview`, { definition, params }),
    /** Field groups of a database table source at a relationship path ('' = base table and its direct links). */
    sourceFields: (source: string, path = '') =>
      api.post<{ groups: ReportFieldGroup[] }>(`${base}/source-fields`, { source, path }),
    /** Metadata of given field keys of a database table source, and the keys that no longer exist. */
    resolveFields: (source: string, keys: string[]) =>
      api.post<{ fields: ReportSourceField[]; missing: { key: string; reason: string }[] }>(`${base}/source-fields`, { source, keys }),
    validate: (definition: ReportDefinitionInput) =>
      api.post<{ valid: boolean; joinPaths: string[] }>(`${base}/validate`, { definition }),
    export: (id: string, format: ReportExportFormat, params: ReportParams = {}) =>
      downloadFile(`${base}/reports/${id}/export`, { format, params }, `report.${format}`),
    /** The report's PDF export, opened in a new tab for the browser's Print / Save as PDF. */
    printPdf: (id: string, params: ReportParams = {}) =>
      openFileInTab(`${base}/reports/${id}/export`, { format: 'pdf', params }),
  };
}
export type ReportBuilderApi = ReturnType<typeof reportBuilderApiFor>;

// ── Production Tracking (top-level menu; backend: legacy-erp/production-tracking) ──
/** Query string of the tracking filters (empty values left out). */
export function trackingQuery(params: Record<string, string | number | null | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && String(v).trim() !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}
/** Downloads a GET file response (Production Tracking's Excel / PDF export). */
async function downloadGetFile(path: string, fallbackName: string) {
  const token = typeof window !== 'undefined' ? localStorage.getItem('auth_token') : null;
  const res = await fetch(`${BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'Export failed' }));
    const error = new Error(err.message || 'Export failed');
    (error as any).status = res.status;
    throw error;
  }
  const plain = /filename="([^"]+)"/i.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = plain || fallbackName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const PT = '/legacy-erp/production-tracking';
export const productionTrackingApi = {
  access: () => api.get<{ read: boolean; updatePlan: boolean; taskCenter?: boolean }>(`${PT}/access`),
  overview: (f: Record<string, any>) => api.get(`${PT}/overview${trackingQuery(f)}`),
  orders: (f: Record<string, any>) => api.get(`${PT}/orders${trackingQuery(f)}`),
  order: (id: number) => api.get(`${PT}/orders/${id}`),
  stage: (id: number, key: string) => api.get(`${PT}/orders/${id}/stages/${encodeURIComponent(key)}`),
  processes: () => api.get(`${PT}/processes`),
  dispatch: (f: Record<string, any>) => api.get(`${PT}/dispatch${trackingQuery(f)}`),
  plan: (id: number) => api.get(`${PT}/orders/${id}/plan`),
  savePlan: (id: number, rows: unknown[]) => api.put(`${PT}/orders/${id}/plan`, { rows }),
  departments: (f: Record<string, any>) => api.get(`${PT}/departments${trackingQuery(f)}`),
  materials: (f: Record<string, any>) => api.get(`${PT}/materials${trackingQuery(f)}`),
  daily: (f: Record<string, any>) => api.get(`${PT}/daily${trackingQuery(f)}`),
  delayed: (f: Record<string, any>) => api.get(`${PT}/delayed${trackingQuery(f)}`),
  exportFile: (f: Record<string, any>, format: 'xlsx' | 'pdf') => downloadGetFile(`${PT}/export${trackingQuery({ ...f, format })}`, `production-tracking.${format}`),
};
// Production TNA (Time & Action) — backend legacy-erp/production-tna.controller.ts.
const TNA = '/legacy-erp/production-tna';
export const productionTnaApi = {
  access: () => api.get<{ read: boolean; create: boolean; update: boolean; delete: boolean }>(`${TNA}/access`),
  refs: (kind: string, search?: string) => api.get<any[]>(`${TNA}/refs/${kind}${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  list: (q: { search?: string; inUse?: string; page?: number; pageSize?: number }) => api.get(`${TNA}${trackingQuery(q)}`),
  get: (id: number) => api.get(`${TNA}/${id}`),
  create: (body: unknown) => api.post(TNA, body),
  update: (id: number, body: unknown) => api.put(`${TNA}/${id}`, body),
  remove: (id: number) => api.delete(`${TNA}/${id}`),
  preview: (id: number, body: { workOrderId: number; startDate?: string }) => api.post(`${TNA}/${id}/assign/preview`, body),
  assign: (id: number, body: { workOrderId: number; startDate?: string; confirm?: boolean }) => api.post(`${TNA}/${id}/assign`, body),
  unassign: (assignmentId: number) => api.delete(`${TNA}/assignments/${assignmentId}`),
  hold: (lineId: number, body: { onHold: boolean; reason?: string }) => api.put(`${TNA}/assignment-lines/${lineId}/hold`, body),
  tracking: (q: { tnaId?: number; workOrderId?: number; status?: string; search?: string }) => api.get(`${TNA}/tracking${trackingQuery(q)}`),
  milestone: (lineId: number, body: { status: string | null; round?: number | null; submittedAt?: string | null; doneAt?: string | null; remarks?: string | null }) =>
    api.put(`${TNA}/assignment-lines/${lineId}/milestone`, body),
  remarks: (assignmentId: number, body: { remarks: string | null }) => api.put(`${TNA}/assignments/${assignmentId}/remarks`, body),
  exportSheet: (q: { tnaId?: number; status?: string; search?: string }) => downloadGetFile(`${TNA}/sheet/export${trackingQuery(q)}`, 'tna-sheet.xlsx'),
  // Re-plan following processes: preview, then confirm with the previewed version (a 409 carries a fresh preview).
  replanPreview: (assignmentId: number) => api.post(`${TNA}/assignments/${assignmentId}/replan/preview`, {}),
  replan: (assignmentId: number, version: string) => api.post(`${TNA}/assignments/${assignmentId}/replan`, { version }),
};

// Line-wise Production TNA (backend legacy-erp/line-tna.controller.ts): Production Lines (MA_Line), Teams, an order's
// line allocation (drafts → preview → approve; cancel), and the multi-line Grand Gantt with its Excel / PDF export.
const LINE_TNA = '/legacy-erp/line-tna';
export type LineTnaGanttQuery = {
  workOrderIds?: string; lineIds?: string; processIds?: string; teamIds?: string; departmentIds?: string; employeeId?: string;
  from?: string; to?: string; criticalOnly?: string;
};
export const lineTnaApi = {
  access: () => api.get<{ read: boolean; create: boolean; update: boolean; delete: boolean; approve: boolean; postProduction: boolean }>(`${LINE_TNA}/access`),
  refs: (kind: string, search?: string) => api.get<any[]>(`${LINE_TNA}/refs/${kind}${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  lines: (q: { search?: string; inUse?: string } = {}) => api.get<any[]>(`${LINE_TNA}/lines${trackingQuery(q)}`),
  line: (id: number) => api.get(`${LINE_TNA}/lines/${id}`),
  saveLine: (id: number | null, body: unknown) => (id ? api.put(`${LINE_TNA}/lines/${id}`, body) : api.post(`${LINE_TNA}/lines`, body)),
  removeLine: (id: number) => api.delete(`${LINE_TNA}/lines/${id}`),
  teams: (q: { search?: string } = {}) => api.get<any[]>(`${LINE_TNA}/teams${trackingQuery(q)}`),
  saveTeam: (id: number | null, body: unknown) => (id ? api.put(`${LINE_TNA}/teams/${id}`, body) : api.post(`${LINE_TNA}/teams`, body)),
  removeTeam: (id: number) => api.delete(`${LINE_TNA}/teams/${id}`),
  order: (workOrderId: number) => api.get(`${LINE_TNA}/orders/${workOrderId}`),
  saveDrafts: (workOrderId: number, body: { allocations: unknown[]; version?: string }) => api.put(`${LINE_TNA}/orders/${workOrderId}/allocations`, body),
  preview: (workOrderId: number, body: { allocationIds?: number[] } = {}) => api.post(`${LINE_TNA}/orders/${workOrderId}/preview`, body),
  // 409 = plan dates change and confirm was not sent, or the allocation changed since the preview: preview again.
  approve: (workOrderId: number, body: { allocationIds?: number[]; confirm?: boolean; version?: string }) => api.post(`${LINE_TNA}/orders/${workOrderId}/approve`, body),
  cancel: (allocationId: number, reason?: string) => api.post(`${LINE_TNA}/allocations/${allocationId}/cancel`, { reason }),
  // Phase B — daily plan / actual / handover / reallocation (line-tna-daily.controller.ts).
  reallocate: (allocationId: number, body: { toLineId: number; quantity: number; plannedStart: string; reason: string }) => api.post(`${LINE_TNA}/allocations/${allocationId}/reallocate`, body),
  dailyBoard: (q: { date?: string; lineId?: number; workOrderId?: number }) => api.get(`${LINE_TNA}/daily/board${trackingQuery(q)}`),
  dailyProcess: (lineProcessId: number) => api.get(`${LINE_TNA}/daily/processes/${lineProcessId}`),
  savePlans: (entries: { lineProcessId: number; planDate: string; shiftId?: string | null; plannedQty: number | null; remarks?: string | null }[]) => api.put(`${LINE_TNA}/daily/plans`, { entries }),
  generatePlans: (lineProcessIds: number[]) => api.post(`${LINE_TNA}/daily/plans/generate`, { lineProcessIds }),
  postActual: (body: Record<string, unknown>) => api.post(`${LINE_TNA}/daily/actuals`, body),
  updateActual: (id: number, body: Record<string, unknown>) => api.put(`${LINE_TNA}/daily/actuals/${id}`, body),
  deleteActual: (id: number, reason: string) => api.post(`${LINE_TNA}/daily/actuals/${id}/delete`, { reason }),
  handovers: (q: { workOrderId?: number; lineId?: number; status?: string } = {}) => api.get<any[]>(`${LINE_TNA}/handovers${trackingQuery(q)}`),
  issueHandover: (body: { fromLineProcessId: number; toLineProcessId: number; qty: number; handoverDate: string; remarks?: string | null; requestKey?: string }) => api.post(`${LINE_TNA}/handovers`, body),
  receiveHandover: (id: number, body: { acceptedQty: number; rejectedQty: number; receivedDate: string; remarks?: string | null }) => api.post(`${LINE_TNA}/handovers/${id}/receive`, body),
  cancelHandover: (id: number, reason: string) => api.post(`${LINE_TNA}/handovers/${id}/cancel`, { reason }),
  gantt: (q: LineTnaGanttQuery) => api.get(`${LINE_TNA}/gantt${trackingQuery(q)}`),
  exportGantt: (q: LineTnaGanttQuery, format: 'xlsx' | 'pdf') =>
    downloadGetFile(`${LINE_TNA}/gantt/export${trackingQuery({ ...q, format })}`, `line-wise-tna.${format}`),
  // Phase C: line-wise reports (C, D, E, G, H, I), the TNA dashboard and the line figures of the order reports.
  report: (report: LineReportKey, q: LineReportQuery) => api.get<any>(`${LINE_TNA}/reports/${report}${trackingQuery(q)}`),
  exportReport: (report: LineReportKey, q: LineReportQuery) => downloadGetFile(`${LINE_TNA}/reports/${report}/export${trackingQuery(q)}`, `line-${report}.xlsx`),
  dashboard: (q: LineReportQuery = {}) => api.get<any>(`${LINE_TNA}/reports/dashboard${trackingQuery(q)}`),
  orderLines: (workOrderIds: number[]) => api.get<Record<string, any>>(`${LINE_TNA}/reports/order-lines${trackingQuery({ workOrderIds: workOrderIds.join(",") })}`),
};
export type LineReportKey = 'line-tracking' | 'process-detail' | 'plan-vs-actual' | 'delays' | 'efficiency' | 'people' | 'expense';
export type LineReportQuery = { from?: string; to?: string; status?: string; employeeId?: string; workOrderIds?: string; lineIds?: string; processIds?: string; teamIds?: string };

// ── Users & Roles — ERP-wide screen access (backend: modules/access, common/security/screen-access.ts) ──────────
export interface MyAccess { ready: boolean; admin: boolean; legacy: boolean; screens: Record<string, string[]>; governed: string[] }
export interface AccessNode { key: string; kind: 'module' | 'submodule' | 'screen'; parentKey: string | null; title: string; href: string | null; actions: string[]; backend: string[] }
export interface AccessRole { id: string; name: string; description: string | null; isSystem: boolean; managed: boolean; users: number; grants: number; legacyPermissions: number }
export interface AccessOverride { nodeKey: string; action: string; effect: 'grant' | 'deny' }
export const accessApi = {
  me: () => api.get<MyAccess>('/access/me'),
  catalog: () => api.get<{ nodes: AccessNode[]; labels: Record<string, string> }>('/access/catalog'),
  syncCatalog: (nodes: { key: string; kind: string; parentKey: string | null; title: string; href: string | null; sortOrder: number }[]) =>
    api.post<{ nodes: AccessNode[]; labels: Record<string, string> }>('/access/catalog/sync', { nodes }),
  coverage: () => api.get<any>('/access/coverage'),
  roles: () => api.get<AccessRole[]>('/access/roles'),
  createRole: (body: { name: string; description?: string | null; copyFromRoleId?: string | null }) => api.post<AccessRole>('/access/roles', body),
  updateRole: (id: string, body: { name?: string; description?: string | null }) => api.put<AccessRole>(`/access/roles/${id}`, body),
  deleteRole: (id: string) => api.delete(`/access/roles/${id}`),
  matrix: (id: string) => api.get<{ role: { id: string; name: string; isSystem: boolean; managed: boolean }; grants: Record<string, string[]> }>(`/access/roles/${id}/matrix`),
  saveMatrix: (id: string, grants: Record<string, string[]>) => api.put<{ role: any; grants: Record<string, string[]> }>(`/access/roles/${id}/matrix`, { grants }),
  users: () => api.get<any[]>('/access/users'),
  setUserRoles: (id: string, roleIds: string[]) => api.put<any>(`/access/users/${id}/roles`, { roleIds }),
  overrides: (id: string) => api.get<AccessOverride[]>(`/access/users/${id}/overrides`),
  saveOverrides: (id: string, overrides: AccessOverride[]) => api.put<AccessOverride[]>(`/access/users/${id}/overrides`, { overrides }),
  effective: (id: string) => api.get<any>(`/access/users/${id}/effective`),
};

// ── Approval Matrix (Users & Access Control → Approval Matrix; backend modules/approval/approval-matrix*) ──
export interface ApprovalMatrixLevel { level: number; roleIds: string[] }
export interface ApprovalMatrixBand { id?: string; upToAmount: number | null; levels: ApprovalMatrixLevel[] }
export interface ApprovalMatrixScreen {
  screenKey: string; screenName: string; group: string; approvalRequired: boolean; selfApprovalAllowed: boolean;
  updatedAt: string | null; bands: ApprovalMatrixBand[]; pending: number;
}
/** A document's walk through its approval levels (ApprovalProgress), as approval-status endpoints return it. */
export interface ApprovalProgressInfo {
  amount: number | null; currentLevel: number;
  levels: { level: number; roleIds: string[]; roleNames: string[] }[];
  steps: { level: number; userId: string; userName: string | null; at: string; remarks: string | null }[];
}
export const approvalMatrixApi = {
  list: () => api.get<{ screens: ApprovalMatrixScreen[]; roles: { id: string; name: string; isSystem: boolean }[] }>('/approval-matrix'),
  save: (body: { screenKey: string; approvalRequired: boolean; selfApprovalAllowed: boolean; bands: ApprovalMatrixBand[] }) =>
    api.put<ApprovalMatrixScreen>('/approval-matrix', body),
};

// Production TNA → Task Center (backend legacy-erp/task-center.controller.ts): read-only — Order TNA + Line-wise TNA
// processes as tasks; My / Department / Company scopes, each with its own right.
export type TaskScope = 'my' | 'department' | 'company';
export type TaskStatus = 'not-started' | 'in-progress' | 'completed' | 'overdue' | 'on-hold';
export interface TaskAssignee { kind: 'supervisor' | 'team' | 'resource'; id: string; name: string; employeeIds: string[] }
export interface TaskCounts { total: number; inProgress: number; notStarted: number; completed: number; overdue: number; onHold: number; completedToday: number }
export interface TaskEmployee { id: string; name: string; employeeNumber: string; departmentId: string | null; departmentName: string | null }
export interface ManualRequirementInput { inventoryId: number; colorCardId?: string | null; quantity?: number | null; sizes?: { size: string; quantity: number }[] | null }
export type TaskWorkMode = 'inhouse' | 'subcontract' | 'purchase';
export type TaskRequirementType = 'fabric' | 'yarn' | 'trim' | 'ornament';
export interface TaskItem {
  key: string; kind: 'order' | 'line'; id: number; workOrderId: number; workOrderNo: string | null; customer: string | null;
  style: { code: string | null; name: string | null }; deliveryDate: string | null; tnaId: number | null; tnaNo: string | null;
  itemNo: number; processId: number; processCode: string | null; processName: string; activity: string | null;
  line: { id: number; code: string | null; name: string | null; quantity: number | null } | null;
  department: { id: string; name: string } | null; assignees: TaskAssignee[];
  plannedStart: string | null; plannedEnd: string | null; actualStart: string | null; actualEnd: string | null;
  plannedQty: number | null; completedQty: number | null; unit: string | null; progress: number | null;
  status: TaskStatus; delayDays: number; onHold: boolean; holdReason: string | null;
  milestone: { status: string | null; round: number | null; label: string | null; submittedAt: string | null; doneAt: string | null; remarks: string | null } | null;
  hasProduction: boolean; mine: boolean;
  /** From the Process Card "Work done by" (null = not set). Subcontract / purchase figures come from their documents. */
  workMode: TaskWorkMode | null; subcontractType: { id: number; name: string | null } | null; requirementType: TaskRequirementType | null;
}
export interface TaskList { scope: TaskScope; today: string; truncated: boolean; employee: TaskEmployee | null; counts: Partial<Record<TaskScope, TaskCounts>>; tasks: TaskItem[] }
export interface TaskCenterAccess { read: boolean; department: boolean; company: boolean; holdAndMilestone: boolean; openTna: boolean; openLineDaily: boolean; productionEntry?: boolean; employee: TaskEmployee | null }
const TASK_CENTER = '/legacy-erp/task-center';
export const taskCenterApi = {
  access: () => api.get<TaskCenterAccess>(`${TASK_CENTER}/access`),
  tasks: (scope: TaskScope) => api.get<TaskList>(`${TASK_CENTER}/${scope}`),
};
