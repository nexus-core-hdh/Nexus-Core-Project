// Production TNA → Task Center — the pure part (no I/O). User decisions 2026-12-28 (memory task-center-decisions):
//   • a task is an existing record, never a copy: an Order TNA process (WorkOrderTnaLine) or a Line-wise TNA process
//     (WorkOrderLineProcess of an approved allocation). No task table, no status of its own.
//   • status / progress come from the same calculations as TNA vs Actual (production entries, milestones, On Hold) and
//     Line-wise Gantt (line daily actuals) — the Task Center only reads them.
//   • the signed-in user is the Employee Card whose "Login User" (EmployeeCard.userId) is that user.
//   • scopes: My = tasks naming that employee (supervisor, team member or team supervisor, resource's employee);
//     Department = tasks of that employee's department (the task's own department, or one of its people works there);
//     Company = every task. Department and Company each need their own right (task-center:department / :company).
import type { TnaStatus } from './production-tna.calc';

export const TASK_SCOPES = ['my', 'department', 'company'] as const;
export type TaskScope = (typeof TASK_SCOPES)[number];
export type TaskStatus = 'not-started' | 'in-progress' | 'completed' | 'overdue' | 'on-hold';
export const TASK_STATUSES: TaskStatus[] = ['not-started', 'in-progress', 'completed', 'overdue', 'on-hold'];
export type TaskKind = 'order' | 'line';
export type LineProcessStatus = 'completed' | 'delayed' | 'in-progress' | 'due' | 'planned';

export interface TaskPerson { id: string; name: string; departmentId: string | null }
export interface TaskAssignee {
  /** supervisor = an Employee Card; team = a Production Team (its supervisor + members); resource = a Resource Card. */
  kind: 'supervisor' | 'team' | 'resource';
  id: string;
  name: string;
  /** The Employee Cards this assignee stands for (a team: supervisor + members; a resource: its employee). */
  employeeIds: string[];
}

export interface TaskRow {
  key: string;
  kind: TaskKind;
  /** WorkOrderTnaLine.id (order) or WorkOrderLineProcess.id (line). */
  id: number;
  workOrderId: number;
  workOrderNo: string | null;
  customer: string | null;
  style: { code: string | null; name: string | null };
  deliveryDate: string | null;
  tnaId: number | null;
  tnaNo: string | null;
  itemNo: number;
  processId: number;
  processCode: string | null;
  processName: string;
  activity: string | null;
  line: { id: number; code: string | null; name: string | null; quantity: number | null } | null;
  department: { id: string; name: string } | null;
  assignees: TaskAssignee[];
  plannedStart: string | null;
  plannedEnd: string | null;
  actualStart: string | null;
  actualEnd: string | null;
  plannedQty: number | null;
  completedQty: number | null;
  unit: string | null;
  /** 0–100, null when there is nothing to measure against. */
  progress: number | null;
  status: TaskStatus;
  delayDays: number;
  onHold: boolean;
  holdReason: string | null;
  /** Order tasks only: the TNA Sheet milestone (null for line tasks). */
  milestone: { status: string | null; round: number | null; label: string | null; submittedAt: string | null; doneAt: string | null; remarks: string | null } | null;
  hasProduction: boolean;
  /** Every Employee Card the task names (for the My scope). */
  employeeIds: string[];
  /** The departments of those employees (for the Department scope). */
  employeeDepartmentIds: string[];
}

/** TNA vs Actual's status → the Task Center's ("delayed" is shown as Overdue). */
export function orderTaskStatus(s: TnaStatus): TaskStatus {
  return s === 'delayed' ? 'overdue' : s;
}

/** Line-wise Gantt's status → the Task Center's: due / planned have no actual yet = Not Started. */
export function lineTaskStatus(s: LineProcessStatus): TaskStatus {
  if (s === 'completed') return 'completed';
  if (s === 'delayed') return 'overdue';
  if (s === 'in-progress') return 'in-progress';
  return 'not-started';
}

export interface Me { employeeId: string; departmentId: string | null }

/** Is the task in the scope for this user? Without a linked employee, My and Department hold nothing. */
export function inScope(t: Pick<TaskRow, 'employeeIds' | 'employeeDepartmentIds' | 'department'>, scope: TaskScope, me: Me | null): boolean {
  if (scope === 'company') return true;
  if (!me) return false;
  if (scope === 'my') return t.employeeIds.includes(me.employeeId);
  if (!me.departmentId) return false;
  return t.department?.id === me.departmentId || t.employeeDepartmentIds.includes(me.departmentId);
}

export interface ScopeCounts { total: number; inProgress: number; notStarted: number; completed: number; overdue: number; onHold: number; completedToday: number }

export function countTasks(rows: Pick<TaskRow, 'status' | 'actualEnd'>[], today: string): ScopeCounts {
  const n = (s: TaskStatus) => rows.filter((r) => r.status === s).length;
  return {
    total: rows.length, inProgress: n('in-progress'), notStarted: n('not-started'), completed: n('completed'), overdue: n('overdue'), onHold: n('on-hold'),
    completedToday: rows.filter((r) => r.status === 'completed' && r.actualEnd === today).length,
  };
}

/** The first department found: the task's own, else its resource's, else its process card's, else its supervisor's. */
export function taskDepartment(candidates: (string | null | undefined)[]): string | null {
  for (const c of candidates) if (c) return c;
  return null;
}

/** Most urgent first: overdue, in progress, not started, on hold, completed — then the earliest planned finish. */
const ORDER: Record<TaskStatus, number> = { overdue: 0, 'in-progress': 1, 'not-started': 2, 'on-hold': 3, completed: 4 };
export function compareTasks(a: Pick<TaskRow, 'status' | 'plannedEnd' | 'workOrderNo' | 'itemNo'>, b: Pick<TaskRow, 'status' | 'plannedEnd' | 'workOrderNo' | 'itemNo'>): number {
  return ORDER[a.status] - ORDER[b.status]
    || (a.plannedEnd ?? '9999').localeCompare(b.plannedEnd ?? '9999')
    || (a.workOrderNo ?? '').localeCompare(b.workOrderNo ?? '')
    || a.itemNo - b.itemNo;
}
