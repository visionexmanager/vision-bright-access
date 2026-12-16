// Questions from the owner's Telegram chat, answered with the sentences the
// Alexa skill speaks and a few that only the chat has. Long polling, so nothing new is exposed to the internet.
// Only the owner's chat and, for grid questions alone, the grid group are
// answered; everyone else gets silence.
import { GridChat } from "./grid-chat.js";
import { History } from "./history.js";
import { LoadSwitch } from "./load-switch.js";
import { readOrder } from "./order-words.js";
import { gridHours, heater, runtime, week } from "./insights.js";
import { gapFrom, gapOf, wallClock } from "./monitor.js";
import { answer, messages } from "./speech.js";
import { telegram, telegramCall } from "./telegram.js";
import { forecast, headroom, NOT_SET } from "./weather.js";

// One inner list is one row of buttons.
const ROWS = [
  [["battery", "البطارية"], ["runtime", "بتكفّي البطارية؟"]],
  [["solar", "الإنتاج"], ["load", "المصروف"]],
  [["compare", "الألواح مكفّية؟"], ["heater", "فيني شغّل السخان؟"]],
  [["weather", "الطقس والإنتاج"], ["headroom", "قديش فيني حمّل؟"]],
  [["grid", "كهربا الدولة"], ["gridhours", "ساعات الدولة"]],
  [["today", "إنتاج اليوم"], ["week", "تقرير الأسبوع"]],
  [["status", "كل شي"]],
  [["swoff", "طفّي المفتاح"], ["swon", "شغّل المفتاح"]],
  [["autoon", "شغّل الفصل التلقائي"], ["autooff", "وقّف الفصل التلقائي"]],
  [["mute", "اسكت ساعتين"], ["unmute", "رجّع الرنّة"]],
  [["plug1off", "طفّي غسالة فيستل"], ["plug1on", "شغّل غسالة فيستل"]],
  [["plug2off", "طفّي غسالة ناشيونال"], ["plug2on", "شغّل غسالة ناشيونال"]],
  [["plug3off", "طفّي الجلاية"], ["plug3on", "شغّل الجلاية"]],
  [["plugauto", "شغّل فصل الغسالات"], ["plugmanual", "وقّف فصل الغسالات"]],
  [["plugstatus", "حالة الغسالات"]],
  [["heatstatus", "حالة السخانات"]],
  [["heaton", "شغّل إدارة السخانات"], ["heatoff", "وقّف إدارة السخانات"]],
  [["orders", "أوامري"], ["cancelorders", "ألغي الأوامر"]],
  [["calltest", "جرّب الاتصال"]],
];
const QUESTIONS = ROWS.flat();
const MUTE_MS = 2 * 60 * 60 * 1000;
const TOPICS = new Set(QUESTIONS.map(([topic]) => topic));
const LONG_POLL_SECONDS = 50;

// Inline buttons: their presses reach a bot in a group even in privacy mode.
const keyboard = (rows) => ({
  inline_keyboard: rows.map((row) => row.map(([topic, text]) => ({ text, callback_data: topic }))),
});
export const KEYBOARD = keyboard(ROWS);

// Everything the grid group can ask. Nothing about the house.
const GRID_QUESTIONS = [["grid", "كهربا الدولة"], ["gridhours", "ساعات الدولة اليوم"]];
const GRID_TOPICS = new Set(GRID_QUESTIONS.map(([topic]) => topic));
export const GRID_KEYBOARD = keyboard([GRID_QUESTIONS]);

const COMMANDS = [["menu", "أزرار الأسئلة"], ...QUESTIONS, ["bms", "اضبط نسبة البطارية من شاشة الـ BMS"]]
  .map(([command, description]) => ({ command, description }));

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

/**
 * `/bms 93` from the owner's chat: the number the BMS shows. `/bms` alone asks
 * what the bot thinks. Null for anything else; `percent: null` when the number
 * is missing or not between 0 and 100.
 */
export function readBatterySync({ message }, chatId) {
  if (!message || String(message.chat?.id) !== String(chatId)) return null;
  const text = (message.text ?? "").replace(/[٠-٩]/g, (d) => ARABIC_DIGITS.indexOf(d)).replace("٫", ".");
  const found = /^\/bms(?:@\w+)?(?:\s+(.*))?$/i.exec(text.trim());
  if (!found) return null;
  const given = found[1]?.trim();
  if (given === undefined || given === "") return { ask: true };
  // One number, or one per battery ("74 82"): the banks are taken as equal in
  // size, so the bank is the average.
  const parts = given.split(/\s+/).map((word) => {
    const value = /^(\d{1,3}(?:[.,]\d)?)%?$/.exec(word);
    const percent = value ? Number(value[1].replace(",", ".")) : NaN;
    return percent >= 0 && percent <= 100 ? percent : null;
  });
  if (parts.length > 2 || parts.some((part) => part === null)) return { ask: false, percent: null };
  if (parts.length === 1) return { ask: false, percent: parts[0] };
  return { ask: false, percent: Math.round(((parts[0] + parts[1]) / 2) * 10) / 10, parts };
}

async function batteryAnswer(sync, { battery, monitor }) {
  if (!battery?.enabled) return "سعة البطاريات مش مضبوطة بعد، فما فيني أحسب النسبة.";
  if (!sync.ask && sync.percent === null) return "ما فهمت الرقم. ابعت مثلاً: /bms 93 أو /bms 74 82 (رقم كل بطارية).";
  let inverter;
  let gap;
  try {
    const view = await monitor.current();
    gap = gapOf(view);
    if (!gap) inverter = view.readings.inverterBatteryPercent ?? view.readings.batteryPercent;
  } catch (error) {
    gap = gapFrom(error);
  }
  // Without fresh samples the count stands still, so it is not told as the level now.
  const blind = gap && messages("ar-SA").noData(gap);
  if (sync.ask && blind) return blind;
  const said = inverter === undefined ? "" : ` الإنفيرتر بيقول ${Math.round(inverter)} بالمية.`;
  if (sync.ask) {
    return battery.calibrated
      ? `تقديري هلق ${Math.round(battery.data.percent)} بالمية.${said} لتضبطه ابعت /bms مع الرقم اللي عالـ BMS.`
      : `لسا ما ضبطت النسبة، فعم عرض رقم الإنفيرتر.${said} ابعت /bms مع الرقم اللي عالـ BMS لأبدأ أحسبها بنفسي.`;
  }
  const { before, after } = battery.calibrate(sync.percent);
  const of = sync.parts ? ` (معدّل ${sync.parts[0]} و${sync.parts[1]})` : "";
  if (blind) return `ضبطتها على ${Math.round(after)} بالمية${of}، بس ما رح تتحرك لحد ما ترجع القراءة. ${blind}`;
  if (before === null) {
    return `تمام، ضبطت البطارية على ${Math.round(after)} بالمية${of}.${said} من هلق بحسبها من الشحن والتفريغ. كل فترة ابعت /bms مع رقم الـ BMS لأضبطها.`;
  }
  return `ضبطتها على ${Math.round(after)} بالمية${of}. تقديري كان ${Math.round(before)}.${said}`;
}

/** What an update asks, or null if it is not a question from `chatId`. */
export function readQuestion({ message, callback_query: query }, chatId, topics = TOPICS) {
  const chat = query ? query.message?.chat : message?.chat;
  if (!chat || String(chat.id) !== String(chatId)) return null;
  const asked = query ? query.data : /^\/(\w+)/.exec(message.text ?? "")?.[1];
  const topic = asked === "start" ? "menu" : asked;
  return topic === "menu" || topics.has(topic) ? { topic, queryId: query?.id } : null;
}

const isGroup = (chat) => chat?.type === "group" || chat?.type === "supergroup";

/** A group asking to become the grid group: the bot was added, or /grid was sent. */
export function readNewGroup({ message, my_chat_member: change }, chatId) {
  const chat = change?.chat ?? message?.chat;
  if (!isGroup(chat) || String(chat.id) === String(chatId)) return null;
  const added = change && ["member", "administrator"].includes(change.new_chat_member?.status) &&
    ["left", "kicked"].includes(change.old_chat_member?.status);
  const asked = /^\/grid(@\w+)?\b/.test(message?.text ?? "");
  return added || asked ? { id: String(chat.id), title: String(chat.title ?? "").slice(0, 60) } : null;
}

// Buttons that act on the house. Only the owner's chat reaches them.
async function switchAnswer(topic, loadSwitch) {
  if (!loadSwitch.configured) return "المفتاح مش مضبوط بعد.";
  if (topic === "autoon") {
    loadSwitch.setAuto(true);
    return "الفصل التلقائي شغّال. بفصل المفتاح بس لما البطارية عم تدفع فرق حمل تقيل، وبخبّرك بكل خطوة.";
  }
  if (topic === "autooff") {
    loadSwitch.setAuto(false);
    return "وقّفت الفصل التلقائي. ما رح طفّي ولا شغّل شي لحالي." +
      (loadSwitch.data.cut ? " انتبه: المفتاح بعدو مطفي من فصل سابق." : "");
  }
  const action = topic === "swon" ? "on" : "off";
  if (!(await loadSwitch.manual(action))) return "ما قدرت ابعت الأمر. جرّب من تطبيق المفتاح.";
  return action === "on" ? "بعتت أمر التشغيل للمفتاح." : "بعتت أمر الطفي للمفتاح.";
}

async function plugAnswer(topic, plugs) {
  if (!plugs?.configured) return "الغسالات مش مضبوطة بعد.";
  if (topic === "plugstatus") return plugs.describe();
  if (topic === "plugauto") {
    plugs.setAuto(true);
    return "فصل الغسالات التلقائي شغّال. بفصلهم لما البطارية عم تدفع فرق حمل تقيل، وبخبّرك بكل خطوة.";
  }
  if (topic === "plugmanual") {
    plugs.setAuto(false);
    return "وقّفت فصل الغسالات التلقائي. " + plugs.describe();
  }
  const [, id, action] = /^plug(\d)(on|off)$/.exec(topic);
  const plug = plugs.plug(Number(id));
  if (!plug) return "هالمفتاح مش مضبوط بعد.";
  if (!(await plugs.manual(plug.id, action))) return "ما قدرت ابعت الأمر. جرّب من تطبيق Smart Life.";
  return `بعتت أمر ${action === "on" ? "التشغيل" : "الطفي"} لـ${plug.name}.`;
}

const ORDER_EXAMPLE = "اكتبلي متلاً: «بس تجي الدولة شغّل غسالة ناشيونال، وبعد ساعة شغّل السخان الموف»، أو «طفّي الجلاية»، أو «ألغي الأمر».";

async function orderAnswer(asked, { orders, monitor, timeZone, now }) {
  if (asked.kind === "cancel") return orders.cancel();
  if (asked.kind === "list") return `${orders.describe()}\n${ORDER_EXAMPLE}`;
  if (asked.kind === "problem") return `ما نفّذت شي. ${asked.problem}\n${ORDER_EXAMPLE}`;
  const view = await monitor.current().catch(() => null);
  const gridOn = view && !gapOf(view) ? view.readings.gridOn : undefined;
  return orders.give(asked, { gridOn }, { ...wallClock(now(), timeZone), at: now() });
}

async function answerFor(topic, { monitor, history, weather, loadSwitch, heaters, plugs, orders, ring, send, settings, mute, timeZone, now }) {
  const t = messages("ar-SA");
  if (topic === "menu") return "شو بدك تعرف؟";
  if (["swoff", "swon", "autoon", "autooff"].includes(topic)) return switchAnswer(topic, loadSwitch);
  if (topic === "orders" || topic === "cancelorders") {
    if (!orders) return "الأوامر مش مضبوطة بعد.";
    return orderAnswer({ kind: topic === "orders" ? "list" : "cancel" }, { orders });
  }
  if (topic.startsWith("plug")) return plugAnswer(topic, plugs);
  if (topic === "heatstatus") return heaters ? heaters.describe() : "السخانات مش مضبوطة بعد.";
  if (topic === "heaton" || topic === "heatoff") {
    if (!heaters?.configured) return "السخانات مش مضبوطة بعد.";
    heaters.setAuto(topic === "heaton");
    return topic === "heaton"
      ? "إدارة السخانات شغّالة. أول شي بطفّي السخانين حتى ابدأ من حالة معروفة، وبعدين بشغّل سخان واحد بس حسب الشمس: الكبير إذا بتكفّيه، وإلا الصغير، ومش الاتنين سوا. ولما البطارية تتعب بطفّي الشغّال."
      : "وقّفت إدارة السخانات. ما رح طفّي ولا شغّل شي لحالي." + (heaters.running ? ` انتبه: سخان ${heaters.running.watts} واط بعدو شغّال من أمر مني.` : "");
  }
  if (topic === "calltest") {
    if (!ring) return "الاتصال مش مضبوط بعد.";
    // Not waited for: the call itself takes half a minute. A refusal is told afterwards.
    ring(true).then((ok) => ok || send("ما نجح الاتصال بعد كم محاولة. يا الخدمة المجانية مزدحمة، جرّب بعد شوي، يا لازم تفوّضها من صفحة الدخول بتلغرام."), () => {});
    return "عم اطلب مكالمة تجربة على تلغرام. لازم ترن خلال دقيقة.";
  }
  if (topic === "mute") {
    mute.until = now() + MUTE_MS;
    return "تمام، التنبيهات العادية رح توصل بلا رنّة لساعتين، للمجموعة كلها. المهمة بتضل ترن.";
  }
  if (topic === "unmute") {
    mute.until = 0;
    return "رجعت الرنّة.";
  }
  if (topic === "week") return week(history.days(), wallClock(now(), timeZone));
  if (topic === "gridhours") {
    return gridToday(history, wallClock(now(), timeZone).day, await currentGap(monitor), t.noData);
  }
  const clock = wallClock(now(), timeZone);
  if (topic === "weather") return weather ? forecast(await weather.get(), clock) : NOT_SET;
  let view;
  try {
    view = await monitor.current();
  } catch (error) {
    return t.noData(gapFrom(error));
  }
  const gap = gapOf(view);
  if (gap) return t.noData(gap);
  const { readings, ageMinutes } = view;
  const estimate = { runtime, heater }[topic];
  const text =
    topic === "headroom"
      ? headroom(readings, await weather?.get().catch(() => null), settings, clock)
      : estimate
        ? estimate(readings, settings)
        : answer(topic, readings, "ar-SA");
  return ageMinutes >= 2 ? `${text} ${t.stale(ageMinutes)}` : text;
}

/**
 * What kind of thing arrived, for the log: whether it came from a chat we
 * answer, and what sort of chat it was. Never an id, a name or the words.
 */
export function describeUpdate({ message, callback_query: query, my_chat_member: change }, known) {
  const chat = query?.message?.chat ?? message?.chat ?? change?.chat;
  return {
    event: "update",
    kind: query ? "button" : change ? "membership" : message ? "message" : "other",
    from: known.includes(String(chat?.id)) ? "known" : "other",
    chat: ["private", "group", "supergroup"].includes(chat?.type) ? chat.type : "unknown",
  };
}

async function currentGap(monitor) {
  try {
    return gapOf(await monitor.current());
  } catch (error) {
    return gapFrom(error);
  }
}

// What was watched today stays true when the readings stop; "until now" does not.
function gridToday(history, day, gap, noData) {
  const today = history.day(day);
  if (!gap) return gridHours(today, history.gridNow());
  const watched = today?.seenMinutes >= 5 ? `${gridHours(today, false)}\n` : "";
  return watched + noData(gap);
}

// The grid group gets the state of the grid and not a word about the house.
const GRID_BLIND = "ما عندي معلومات عن كهربا الدولة هلق، لأنو قراءة النظام مقطوعة.";

async function gridAnswer(topic, { monitor, history, timeZone, now }) {
  if (topic === "menu") return "شو بدك تعرف عن كهربا الدولة؟";
  if (topic === "gridhours") {
    return gridToday(history, wallClock(now(), timeZone).day, await currentGap(monitor), () => GRID_BLIND);
  }
  let view;
  try {
    view = await monitor.current();
  } catch {
    return GRID_BLIND;
  }
  if (gapOf(view) || view.readings.gridOn === undefined) return GRID_BLIND;
  const text = view.readings.gridOn ? "كهربا الدولة موجودة." : "كهربا الدولة قاطعة.";
  return view.ageMinutes >= 2 ? `${text} ${messages("ar-SA").stale(view.ageMinutes)}` : text;
}

/**
 * @param {{token:string, chatId:string, monitor:{current:Function}, history?:object,
 *          gridChat?:GridChat, weather?:{get:Function},
 *          settings?:{batteryWh?:number, heaterWatts?:number}, mute?:{until:number},
 *          timeZone?:string, now?:()=>number, fetchImpl?:typeof fetch}} deps
 * @returns {()=>Promise<void>} one round of waiting for questions
 */
export function createBot({
  token, chatId, monitor, battery = null, history = new History(), settings = {}, mute = { until: 0 },
  gridChat = new GridChat(), weather, loadSwitch = new LoadSwitch(), heaters, plugs, orders, ring, timeZone = "Asia/Beirut", now = () => Date.now(), fetchImpl = fetch,
  log = () => {},
}) {
  const send = telegram({ token, chatId, keyboard: KEYBOARD, fetchImpl });
  const sources = { monitor, history, weather, loadSwitch, heaters, plugs, orders, ring, send, settings, mute, timeZone, now };
  const sendGrid = (text, options) =>
    telegram({ token, chatId: gridChat.id, keyboard: GRID_KEYBOARD, fetchImpl })(text, options);
  let offset;
  let candidate = null;

  // The owner is asked in their own chat; nothing is shared until they say yes.
  async function offer(group) {
    if (group.id === gridChat.id) return;
    candidate = group;
    await telegramCall(token, "sendMessage", {
      chat_id: chatId,
      text: `البوت صار بمجموعة «${group.title}». بدك تصير مجموعة كهربا الدولة؟ رح يوصلها بس إمتى بتجي وإمتى بتقطع.`,
      reply_markup: keyboard([[[`gridyes:${group.id}`, "إي"], ["gridno", "لأ"]]]),
    }, fetchImpl);
  }

  /** True when the update was about setting up the grid group. */
  async function setUp({ callback_query: query, message, my_chat_member: change }) {
    const data = query?.data ?? "";
    if ((data === "gridno" || data.startsWith("gridyes:")) && String(query.message?.chat?.id) === String(chatId)) {
      await telegramCall(token, "answerCallbackQuery", { callback_query_id: query.id }, fetchImpl).catch(() => {});
      const wanted = data.slice("gridyes:".length);
      if (data === "gridno") {
        candidate = null;
        await send("تمام، ما غيّرت شي.");
      } else if (candidate?.id === wanted) {
        gridChat.set(wanted);
        candidate = null;
        await telegramCall(token, "setMyCommands", {
          commands: [["menu", "أزرار الأسئلة"], ...GRID_QUESTIONS].map(([command, description]) => ({ command, description })),
          scope: { type: "chat", chat_id: wanted },
        }, fetchImpl).catch(() => {});
        await sendGrid("من هلق بيوصلكن هون خبر لما تجي كهربا الدولة أو تقطع.");
        await send("تمام، صارت مجموعة كهربا الدولة. لتوقّفها، طلّع البوت منها.");
      } else {
        await send("هالطلب صار قديم. ابعت /grid بالمجموعة التانية من جديد.");
      }
      return true;
    }

    if (gridChat.id) {
      // Telegram gives a group a new id when it becomes a "supergroup".
      if (String(message?.chat?.id) === gridChat.id && message.migrate_to_chat_id) {
        gridChat.set(message.migrate_to_chat_id);
        return true;
      }
      if (String(change?.chat?.id) === gridChat.id && ["left", "kicked"].includes(change.new_chat_member?.status)) {
        gridChat.set("");
        await send("البوت طلع من مجموعة كهربا الدولة، فوقفت الإرسال إلها.");
        return true;
      }
    }

    const group = readNewGroup({ message, my_chat_member: change }, chatId);
    if (!group || group.id === gridChat.id) return false;
    await offer(group);
    return true;
  }

  return async function poll() {
    const first = offset === undefined;
    // `allowed_updates` is left alone on purpose: Telegram remembers it, and the
    // setup script needs to see the bot being added to a group.
    const updates = await telegramCall(
      token,
      "getUpdates",
      first ? { offset: -1, timeout: 0 } : { offset, timeout: LONG_POLL_SECONDS },
      fetchImpl,
      (LONG_POLL_SECONDS + 10) * 1000,
    );
    offset = updates.length ? updates.at(-1).update_id + 1 : (offset ?? 0);
    if (first) return; // what was asked while we were down is not answered now

    for (const update of updates) {
      log(describeUpdate(update, [String(chatId), gridChat.id]));
      if (await setUp(update)) continue;
      const sync = readBatterySync(update, chatId);
      if (sync) {
        await send(await batteryAnswer(sync, { battery, monitor }));
        continue;
      }
      let question = readQuestion(update, chatId);
      const fromGrid = !question && Boolean(gridChat.id);
      if (fromGrid) question = readQuestion(update, gridChat.id, GRID_TOPICS);
      if (!question) {
        // A typed order, from the owner's chat alone. The words are never logged.
        const { message } = update;
        if (!orders || String(message?.chat?.id) !== String(chatId) || !message.text || message.text.startsWith("/")) continue;
        const asked = readOrder(message.text);
        if (asked) await send(await orderAnswer(asked, sources));
        continue;
      }
      // Stops the button's spinner; an expired press is still worth answering.
      if (question.queryId) {
        await telegramCall(token, "answerCallbackQuery", { callback_query_id: question.queryId }, fetchImpl).catch(() => {});
      }
      // The grid group is answered quietly, so one question does not ring the others' phones; the owner's chat rings.
      if (fromGrid) await sendGrid(await gridAnswer(question.topic, sources), { silent: true });
      else await send(await answerFor(question.topic, sources));
    }
  };
}

export function startBot({ log = () => {}, ...deps }) {
  const poll = createBot({ ...deps, log });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());
  const loop = async () => {
    await telegramCall(deps.token, "setMyCommands", { commands: COMMANDS }).catch(() => {});
    let failing = false;
    for (;;) {
      try {
        await poll();
        failing = false;
        await pause(1000);
      } catch (error) {
        // Once per outage, not every half minute.
        if (!failing) log({ event: "bot_failed", message: String(error?.message ?? "").slice(0, 80) });
        failing = true;
        await pause(30_000);
      }
    }
  };
  loop();
}
