const ADMIN_GROUP = 'admin'

// API Gateway passes an array claim on as a string such as "[admin other]". Group names can't hold
// spaces, so splitting on them gives whole names.
function readGroups(claim: unknown): unknown[] {
  if (Array.isArray(claim)) return claim
  if (typeof claim !== 'string' || !claim.startsWith('[') || !claim.endsWith(']')) return []
  return claim.slice(1, -1).split(' ')
}

export function isAdmin(groupsClaim: unknown): boolean {
  return readGroups(groupsClaim).includes(ADMIN_GROUP)
}
