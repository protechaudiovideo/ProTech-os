// Employment classification is separate from permission roles.
type Worker = { employmentType?: string; loginEnabled?: boolean; isActive?: boolean };
export const isEmployee = (worker: Worker) => (worker.employmentType ?? "employee") === "employee";
export const canWorkerLogin = (worker: Worker) => isEmployee(worker) && worker.loginEnabled !== false && worker.isActive !== false;
export const receivesWorkerReminders = canWorkerLogin;
