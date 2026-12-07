# Inverter Alexa skill · مهارة Alexa للإنفيرتر

A private Alexa custom skill that answers spoken questions about the owner's
SmartESS / DESS Monitor solar inverter (battery, house load, solar power, grid).
It runs as its own container on the Visionex server, shares nothing with the
website, and only ever **reads** from the SmartESS cloud (no control action
exists in the code).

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

## التنبيهات الصوتية

أمازون ما بتسمح لمهارة تحكي من عندها، فالصوت بيمرق عبر خدمة خارجية اسمها
[Voice Monkey](https://voicemonkey.io/). بيطلع من السيرفر نص التنبيه ومعرّف
السماعة بس. الخطة المجانية 200 تنبيه بالشهر.

**انتبه:** وثائق الخدمة ما بتذكر العربي. جرّب جملة التجربة قبل ما تعتمد عليها.

### شو بينبّهك

- إجت كهربا الدولة أو قطعت
- البطارية 50 أو 20 أو 5 بالمية
- البطارية تعبّت بالنهار
- الحمل 85 بالمية من قدرة الإنفيرتر أو أكتر
- عطل بالإنفيرتر
- الإنفيرتر ساكت من نص ساعة
- ملخص الساعة 7 المسا

من 11 بالليل لـ7 الصبح بيحكي بس للأشيا العاجلة: بطارية 20 و5، حمل عالي، وعطل.
والتنبيهات غير العاجلة حدّها 6 باليوم.

### الإعداد

1. فعّل مهارة Voice Monkey بتطبيق Alexa بنفس حساب Amazon.
2. فوت على <https://app.voicemonkey.io> واعمل Speaker جديد.
3. بتطبيق Alexa: Routines ثم زيد روتين. الشرط: Smart Home ثم الـ Speaker.
   الفعل: Skills ثم Voice Monkey، على سماعتك.
4. انسخ معرّف الـ Speaker، واعمل Token من صفحة Tokens.
5. بالـ Terminal، واحد ورا التاني:

```powershell
gh secret set VOICEMONKEY_TOKEN
```

```powershell
gh secret set VOICEMONKEY_DEVICE
```

6. شغّل `deploy` وبعدين `test-alert` من الـ workflow.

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
