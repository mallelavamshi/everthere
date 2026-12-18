/**
 * SQL: the comfort_session aliased `s` is a family call (final review I8). That is a call with no org, or one started
 * by a parent of the child through a daycare path (a parent who also runs or teaches at the child's daycare, or who
 * made an org and linked the child to it). Family calls follow the parent rules and notify the parents. Real teacher
 * and shared-tablet calls by non-parents follow the daycare's own rules, but every child call needs the family's plan
 * and uses its minutes (a daycare has none of its own).
 */
export const FAMILY_CALL_SQL = `(s.org_id IS NULL OR EXISTS (
  SELECT 1 FROM child fc JOIN family_member ffm ON ffm.family_id = fc.family_id
  WHERE fc.id = s.child_id AND ffm.user_id = s.caregiver_user_id))`;
