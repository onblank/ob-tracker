import type { EntityStatus } from './types';

export function assertEntityStatusTransition(current: EntityStatus, next: EntityStatus): void {
  if (current === next) return;
  const allowed =
    (current === 'not_started' && (next === 'in_progress' || next === 'completed')) ||
    (current === 'in_progress' && next === 'completed') ||
    (current === 'completed' && next === 'in_progress');
  if (!allowed) throw new Error(`Cannot change status from ${current} to ${next}.`);
}
