# Inverter Alexa skill · مهارة Alexa للإنفيرتر

A private Alexa custom skill that answers spoken questions about the owner's
SmartESS / DESS Monitor solar inverter (battery, house load, solar power, grid).
It runs as its own container on the Visionex server, shares nothing with the
website, and only ever **reads** from the SmartESS cloud (no control action
exists in the code). The one thing it can act on is a switch behind Alexa, and
only when two secret URLs are configured (see «فصل الأحمال التقيلة»).

```
Echo ──(Amazon signs the request)──▶ https://visionex.app/internal/inverter-alexa/alexa
      nginx (two exact routes) ──▶ container 127.0.0.1:8787 ──▶ SmartESS cloud (read-only)
```

## Safety properties (all covered by tests)

- Requests are accepted only with a valid Amazon signature **and** this skill's id;
  with no `ALEXA_SKILL_ID` configured, everything is refused.
- SmartESS credentials live only in GitHub secrets and the container environment.
  They are never written to a log, a URL or a response. The workflow prints reading
  **titles** at most, never values or serial numbers (the repository is public).
- Container: loopback port only, read-only filesystem, no capabilities, 256 MB.
- The nginx change is fenced by markers, checked with `nginx -t`, probed, and rolled
  back automatically if the website stops answering.

## Development

```powershell
cd services/inverter-alexa
npm ci
npm test
```

The exact titles an inverter reports differ by model. `readings.js` matches them by
pattern; run the **probe** action (below) once to see which were recognised and
adjust the patterns if a value is missing.

## شو فيك تسأل

بتبدأ بـ «أليكسا، اسألي نظام الطاقة…» وبعدين:

- أديه نسبة البطارية (ومعها الفولت، وأمبير الشحن أو التفريغ على خط البطارية)
- قديش المصروف (كيلو واط، وأمبير على كهربا البيت، ونسبة قدرة الإنفيرتر)
- قديش أمبير عم تنتج الألواح (كيلو واط، أمبير معادل على البيت، وأمبير وفولت خط الألواح)
- هل الألواح مكفية (الإنتاج مقابل المصروف بأمبير البيت)
- قديش أنتجنا اليوم (كيلو واط ساعة، من المنصة)
- هل إجت كهربا الدولة
- على شو شغال البيت (وضع الإنفيرتر وأولوية التغذية)
- قلّي كل شي

ثلاث أنواع أمبير ما بينخلطوا: خط الألواح (تيار مستمر)، خط البطارية (تيار
مستمر)، وكهربا البيت (220 فولت). المقارنة بين الإنتاج والمصروف بتصير على
كهربا البيت بس، وهي تقريبية (قبل خسائر الإنفيرتر). أمبير خط الألواح محسوب من
الواط والفولت، لأن المنصة ما بتبعته.

إذا البطارية شبه مليانة، الإنفيرتر بياخد من الألواح قد الحاجة بس، فالرقم
الصغير ما بيعني إن الألواح ضعيفة.

## التنبيهات على تلغرام

أمازون ما بتسمح لمهارة تحكي من عندها، فالتنبيهات بتوصل رسالة على تلغرام. بيطلع
من السيرفر نص التنبيه بس.

### شو بينبّهك

- إجت كهربا الدولة أو قطعت
- البطارية 50 أو 20 أو 5 بالمية
- البطارية تعبّت بالنهار
- حمل تقيل (800 واط أو أكتر) قرّب من إنتاج الألواح أو تخطّاه، بين 8 الصبح و5 العصر. **تنبيه بس: ما بيطفي شي.** المنصة بتتأخر كم دقيقة، فهو مش حماية للإنفيرتر
- الحمل 85 بالمية من قدرة الإنفيرتر أو أكتر
- عطل بالإنفيرتر
- الإنفيرتر ساكت من نص ساعة
- ملخص الساعة 7 المسا

### التقارير والتنبيهات الإضافية

- تقرير الصبح (بين 7 و10): البطارية، وأوطى شي وصلتلو بالليل، وكهربا الدولة.
- تقرير الأسبوع (الأحد المسا): مجموع الإنتاج، وأحسن يوم وأضعف يوم.
- مصروف عالي بالليل (فوق 800 واط لربع ساعة). بيرن بس إذا الدولة قاطعة.
- كهربا الدولة عم تشحن البطارية بالنهار.
- إنتاج ضعيف بنص النهار والبطارية مش مليانة.

كل واحد منهن مرة باليوم بالأكتر. سجل آخر 8 أيام محفوظ على volume اسمه `visionex-inverter-alexa-data`.

للتقديرات («بتكفّي البطارية؟» و«فيني شغّل السخان؟») حط سرّين بـ GitHub: `INVERTER_BATTERY_WH` (سعة كل البطاريات بالواط ساعة) و`INVERTER_HEATER_WATTS`، وبعدين `deploy`.

### الطقس وتقدير الألواح

زرّين: «الطقس والإنتاج» (طقس 3 أيام وتقدير كل يوم) و«قديش فيني حمّل؟». وبينضاف سطر عالطقس لتقرير الصبح ولملخص المسا. الطقس من Open-Meteo، مجاني وبلا مفتاح، والمكان بينبعت مقرّب لحوالي 10 كيلومتر.

بدها سرّين بـ GitHub وبعدين `deploy`: `INVERTER_LOCATION` (خط العرض وخط الطول، بينهن فاصلة) و`INVERTER_PANEL_WATTS` (مجموع قدرة الألواح بالواط). التقدير بيفترض ألواح صوب الجنوب بميلان 30 درجة.

### فصل الأحمال التقيلة

مفتاح واي فاي مربوط بأليكسا، السيرفر بيطفيه وبيشغّله برابطين سريين، كل رابط بيشغّل روتين بأليكسا. **ما تحط عليه البراد ولا شي ما بيتحمّل يضل مطفي**، وتأكد إنو قدرة المفتاح بتكفّي الأحمال.

**الإعداد (مرة واحدة):**

1. على موقع «URL Routine Trigger» (virtualsmarthome.xyz) اعمل trigger للطفي وتاني للتشغيل، وفعّل المهارة بتطبيق أليكسا.
2. بتطبيق أليكسا اعمل روتينين: لما يشتغل trigger الطفي طفّي المفتاح، ولما يشتغل التاني شغّلو.
3. احفظ الرابطين، كل واحد بأمر، وبعدين شغّل `deploy`:

```powershell
gh secret set INVERTER_SWITCH_OFF_URL
```

```powershell
gh secret set INVERTER_SWITCH_ON_URL
```

4. بتلغرام جرّب «طفّي المفتاح» و«شغّل المفتاح»، وبعدين اكبس «شغّل الفصل التلقائي». هو مطفي لحد ما تشغّلو.

**كيف بيتصرف:**

- بيفصل لما حمل 800 واط أو أكتر ياخد أكتر من 300 واط من البطارية لست دقايق، بأي ساعة.
- بعد ست دقايق بيتأكد إنو المصروف نزل. إذا ما نزل بيخبّرك وما بيرجّع يشغّل.
- بيرجّع يشغّل لما تجي الدولة أو الشمس تكفّي الحمل يلي نزل، ويضل هيك عشر دقايق، وبس بين 8 و5 (بتتغير بسر `INVERTER_SWITCH_HOURS`).
- بيستنى 20 دقيقة على الأقل بعد الفصل، والمدة بتطول إذا انفصل أكتر من مرة. بعد 4 مرات بيوم بيتركو مطفي لبكرا.
- ما بيتصرف على قراءة قديمة، والمنصة بتتأخر كم دقيقة: **هيدا توفير للبطارية، مش حماية للإنفيرتر**.
- جدول أليكسا بيضل ماشي لحالو، وما بيعرف السيرفر عنو.

### مجموعة كهربا الدولة

مجموعة تانية بيوصلها بس إمتى بتجي الدولة وإمتى بتقطع، وفيها زرّين: «كهربا الدولة» و«ساعات الدولة اليوم». ما بتشوف شي عن البيت.

1. اعمل مجموعة بتلغرام، وضيف عليها البوت والشخص.
2. بيسألك البوت **بمجموعتك الأساسية**. اضغط «إي».
3. إذا ما سأل، ابعت `/grid` بالمجموعة الجديدة.

لتوقّفها، طلّع البوت منها. وإذا شغّلت `setup-telegram.js` من جديد، انتبه لاسم المجموعة قبل ما تأكد.

### أسئلة من تلغرام

تحت كل رسالة من البوت في أزرار: البطارية، الإنتاج، المصروف، الألواح مكفّية،
إنتاج اليوم، كهربا الدولة، وكل شي. وإذا ما في رسالة قريبة، ابعت `/menu`.
البوت بيرد بس على المحادثة المضبوطة بالإعداد، وعلى مجموعة كهربا الدولة بأسئلة الدولة فقط؛ أي حدا تاني ما بيوصلو شي.

### أكتر من شخص

اعمل مجموعة خاصة بتلغرام فيها الأشخاص والبوت، وشغّل الإعداد من جديد: بيختار
المجموعة بدل محادثتك. كل عضو بالمجموعة بيشوف التنبيهات، فما تعمل إلها رابط
دعوة. لتشيل حدا، طلّعو من المجموعة. التوكن ما بينعطى لحدا.

بعد الإعداد لازم `deploy` من جديد.

من 11 بالليل لـ7 الصبح، الرسالة غير العاجلة بتوصل بلا رنّة. العاجل (بطارية 20
و5، حمل عالي، عطل) بيرن.

### الإعداد (مرة واحدة)

1. بتلغرام افتح `@BotFather`، ابعتلو `/newbot`، واختار اسم. بيعطيك توكن.
2. افتح البوت الجديد وابعتلو أي كلمة.
3. على الكمبيوتر، من مجلد `services/inverter-alexa`:

```powershell
node setup-telegram.js
```

   انسخ التوكن قبلها واضغط Enter لما يطلبو. بيحفظ المفتاحين بأسرار GitHub، وبيبعتلك رسالة تجربة.
4. شغّل `deploy` من الـ workflow. وفيك تشغّل `test-alert` لتتأكد من السيرفر.

## الإعداد خطوة بخطوة (للمالك)

### 1) أسرار GitHub (مرة واحدة)

في الـ Terminal، واحدًا واحدًا — سيطلب منك إدخال القيمة ولا تظهر في أي مكان:

```powershell
gh secret set DESS_USER
gh secret set DESS_PASSWORD
```

`DESS_USER` و`DESS_PASSWORD` هما اسم المستخدم وكلمة السر نفسهما في تطبيق SmartESS.

### 2) إنشاء مهارة Alexa

حساب مطوّر Amazon مجاني، وتسجّل بنفس حساب Amazon المرتبط بسماعة Echo:

```powershell
npm i -g ask-cli
ask configure          # يفتح المتصفح لتسجيل الدخول
```

عنوان الخدمة مكتوب مسبقًا في `skill/skill-package/skill.json`. ثم:

```powershell
cd services/inverter-alexa/skill
ask deploy
```

يطبع الأمر **skill id** (يبدأ بـ `amzn1.ask.skill.`). احفظه كسر:

```powershell
gh secret set ALEXA_SKILL_ID
```

### 3) تشغيل الخدمة على السيرفر

Actions ▸ **Deploy inverter Alexa skill** ▸ Run workflow، بالترتيب:

1. `deploy` — يبني الحاوية ويشغّلها ويؤكد أن تسجيل الدخول لـ SmartESS نجح.
2. `expose` — يفتح المسارين في nginx ويتحقق من الموقع ومن رفض الطلبات غير الموقّعة.
3. `probe` — يعرض أسماء القراءات التي يرسلها جهازك (بدون قيم).

### 4) التجربة

- «أليكسا، اسألي نظام الطاقة كم نسبة البطارية» (حساب Alexa عربي)
- "Alexa, ask my inverter what is the battery level" (حساب Alexa إنجليزي)

عند تغيير الأسرار أو الكود، شغّل `deploy` من جديد (يستبدل الحاوية ولا يكرّرها).
