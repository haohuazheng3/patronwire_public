/**
 * Fired on window after the plan changed in place (a change, cancel or resume in the dashboard's PlanPanel), so
 * other parts of the page that keep their own copy of the plan (the dashboard's limits) read it again.
 * A plain module, not a client component, so both sides can import the name.
 */
export const PLAN_CHANGED_EVENT = "pw:plan-changed";
