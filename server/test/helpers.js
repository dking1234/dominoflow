// Test helpers shared by the suites.

/** Insert a user who belongs to `orgId` with `role` (and has it open), like a signed-up member. */
export async function insertUser(db, orgId, { name, email, role = 'member' }) {
  const u = (
    await db.query('INSERT INTO users (active_org_id, name, email, password_hash) VALUES ($1, $2, $3, $4) RETURNING *', [
      orgId,
      name,
      email,
      'x',
    ])
  ).rows[0];
  await db.query('INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)', [orgId, u.id, role]);
  return { ...u, role };
}
