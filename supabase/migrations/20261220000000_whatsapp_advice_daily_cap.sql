-- A WhatsApp sender without a paid plan is advised to subscribe at most five
-- times in 24 hours, then not answered. Messenger/Instagram keep 20 an hour.
--
-- Rollback: re-create chat_free_reply_allow from 20261097000000_chat_signup.sql.

CREATE OR REPLACE FUNCTION public.chat_free_reply_allow(_channel text, _subject text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _sent   integer;
  _window interval;
  _cap    integer;
BEGIN
  IF _channel NOT IN ('whatsapp', 'meta') OR _subject IS NULL OR btrim(_subject) = '' THEN
    RETURN false;
  END IF;
  IF _channel = 'whatsapp' THEN
    _window := interval '24 hours';
    _cap := 5;
  ELSE
    _window := interval '1 hour';
    _cap := 20;
  END IF;
  INSERT INTO public.chat_free_replies AS f (channel, subject, window_start, sent)
  VALUES (_channel, _subject, now(), 1)
  ON CONFLICT (channel, subject) DO UPDATE SET
    window_start = CASE WHEN f.window_start < now() - _window THEN now() ELSE f.window_start END,
    sent         = CASE WHEN f.window_start < now() - _window THEN 1 ELSE f.sent + 1 END
  RETURNING sent INTO _sent;
  RETURN _sent <= _cap;
END;
$$;

REVOKE ALL ON FUNCTION public.chat_free_reply_allow(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chat_free_reply_allow(text, text) TO service_role;
