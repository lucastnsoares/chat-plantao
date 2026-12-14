export function hasReceivedDemand(task, uid) {
  if (task.assigneeId === uid) return true;
  return Array.isArray(task.history) && task.history.some(entry =>
    (entry.action === 'designar' && entry.destinatarioId === uid)
    || (entry.action === 'assumir' && entry.uid === uid));
}

export function compareDistributionCandidates(a, b, strategy = 'received') {
  const byCurrentLoad = a.open - b.open || a.total - b.total;
  const byHistory = a.received - b.received;
  const byLastAssignment = a.lastAt - b.lastAt;
  const byName = a.user.name.localeCompare(b.user.name, 'pt-BR');

  return strategy === 'current'
    ? byCurrentLoad || byLastAssignment || byName
    : byHistory || byCurrentLoad || byLastAssignment || byName;
}

export function countReceivedDemands(tasks, uid) {
  let count = 0;
  for (const task of tasks) {
    if (hasReceivedDemand(task, uid)) count++;
  }
  return count;
}
