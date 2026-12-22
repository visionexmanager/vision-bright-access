-- A subscription order filed from the WhatsApp chat, and the owner changing a
-- pending one before approving it.
--
-- Rollback: DROP FUNCTION public.create_chat_subscription_order(text, text, text);
--   DROP FUNCTION public.owner_edit_subscription_order(text, uuid, text, integer);

-- The number must already be linked to an account. It files through
-- create_subscription_order, acting as that account for this transaction, so
-- price, reuse of a pending order and the pending limit stay in one place.
CREATE OR REPLACE FUNCTION public.create_chat_subscription_order(_wa_phone text, _plan_id text, _method text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _user_id uuid;
  _order   public.subscription_orders;
BEGIN
  SELECT user_id INTO _user_id FROM public.whatsapp_identities
   WHERE wa_phone = _wa_phone AND user_id IS NOT NULL;
  IF _user_id IS NULL THEN
    RETURN jsonb_build_object('status', 'no_account');
  END IF;

  PERFORM set_config('request.jwt.claim.sub', _user_id::text, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', _user_id::text, 'role', 'authenticated')::text, true);
  _order := public.create_subscription_order(_plan_id, _method, 1, _wa_phone);

  RETURN jsonb_build_object('status', 'ok', 'reference', _order.reference_code);
END;
$$;

CREATE OR REPLACE FUNCTION public.owner_edit_subscription_order(
  _reference text,
  _actor_id uuid,
  _plan_id text DEFAULT NULL,
  _months integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _order public.subscription_orders;
  _price numeric(10,2);
  _plan  text;
  _span  integer;
BEGIN
  IF _actor_id IS NULL OR NOT public.has_role(_actor_id, 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_admin');
  END IF;
  SELECT * INTO _order FROM public.subscription_orders
   WHERE reference_code = upper(btrim(_reference)) FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF _order.status <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_reviewed', 'status', _order.status);
  END IF;

  _plan := coalesce(_plan_id, _order.plan_id);
  _span := coalesce(_months, _order.months);
  SELECT b.price_monthly_usd * _span INTO _price FROM public.billing_plans b
   WHERE b.id = _plan AND b.is_active AND b.price_monthly_usd > 0;
  IF _price IS NULL OR _span NOT IN (1, 3, 6, 12) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid');
  END IF;

  UPDATE public.subscription_orders SET plan_id = _plan, months = _span, price_usd = _price
   WHERE id = _order.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.create_chat_subscription_order(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.owner_edit_subscription_order(text, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_chat_subscription_order(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.owner_edit_subscription_order(text, uuid, text, integer) TO service_role;
