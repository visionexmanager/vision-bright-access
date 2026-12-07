-- Three SECURITY DEFINER helpers took any user id and answered for it, so a
-- signed-in account could read another child's coin balance, habit streak or
-- achievements through the REST API. Their only callers are other SECURITY
-- DEFINER functions, which run as the owner and keep working; the site calls
-- none of them directly.

REVOKE EXECUTE ON FUNCTION public.kids_coin_balance(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.kids_habit_streak(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.kids_has_achievement(uuid, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kids_coin_balance(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kids_habit_streak(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kids_has_achievement(uuid, text) TO service_role;
