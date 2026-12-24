import { useState, useEffect } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  Wallet,
  Bot,
  Users,
  IndianRupee,
  Wrench,
  FlaskConical,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  Ban,
  BookOpen,
} from 'lucide-react';

const HERO_ILLUSTRATION = '/src/assets/images/explain_governance_hero_1797770247637.jpg';

interface SlideItem {
  number: number;
  icon: typeof ShieldCheck;
  tamilTitle: string;
  englishTitle: string;
  tamilSimple: string;
  tamilAnalogy: string;
  englishSimple: string;
  englishAnalogy: string;
  visualType:
    | 'hero'
    | 'rules'
    | 'meter'
    | 'guard'
    | 'benefits'
    | 'revenue'
    | 'costs'
    | 'tests';
}

const SLIDES: SlideItem[] = [
  {
    number: 1,
    icon: BookOpen,
    tamilTitle: 'ஏன் இந்த மென்பொருள் தேவை?',
    englishTitle: 'Why is this software needed?',
    tamilSimple:
      'இன்று பல மென்பொருள் நிறுவனங்களும், கடைகளும், தனியார் பணியாளர்களும் ChatGPT, Claude, Gemini போன்ற AI கருவிகளை வேலைக்காகப் பயன்படுத்துகிறார்கள். ஆனால், தவறான கேள்வியோ அல்லது தனிப்பட்ட தகவல்களோ தெரியாமல் அனுப்பப்பட்டால் சிக்கல் வரலாம்; செலவும் திடீரென்று உயர்ந்துவிடும். PolicyGuard அனைத்தையும் ஒரே இடத்தில் பாதுகாப்பாகப் பார்க்க உதவும் ஒரு உதவியாளர்.',
    tamilAnalogy:
      'எளிய உதாரணம்: வீட்டில் பல மின்சாதனங்கள் இருக்கும்போது ஒரு பொதுவான மெயின் ஸ்விட்ச் போர்டு இருப்பது போல, பல AI கருவிகளுக்கான ஒரு பாதுகாப்பான கட்டுப்பாட்டுப் பலகை இது.',
    englishSimple:
      'Developers, freelancers, and startups now use multiple AI tools like OpenAI, Claude, and Gemini every day. Without a single place to review rules, spending, and automated actions, mistakes and surprise bills happen easily.',
    englishAnalogy:
      'Simple example: Just like a home has one main electrical board to see and manage power safely, PolicyGuard is one calm dashboard for responsible AI usage.',
    visualType: 'hero',
  },
  {
    number: 2,
    icon: ShieldCheck,
    tamilTitle: 'AI நிறுவனங்களின் விதிமுறைகளை எப்படிப் புரிந்துகொள்ள உதவுகிறது?',
    englishTitle: 'How does it help understand AI provider rules?',
    tamilSimple:
      'ஒவ்வொரு AI நிறுவனமும் சில விதிமுறைகளை வைத்திருக்கிறது (உதாரணம்: மற்றவர்களின் ரகசிய எண்கள், பாஸ்வேர்டுகள் அல்லது தவறான தகவல்களை அனுப்பக்கூடாது). ஒரு செய்தியை அனுப்பும் முன், PolicyGuard அதைச் சரிபார்த்து, அதில் ஏதேனும் ஆபத்து உள்ளதா என்று எளிய முறையில் காட்டும்; பாதுகாப்பான மாற்று வாக்கியத்தையும் பரிந்துரைக்கும்.',
    tamilAnalogy:
      'எளிய உதாரணம்: ஒரு முக்கிய கடிதத்தை தபாலில் போடும் முன், முகவரியும் தகவலும் சரியாக உள்ளதா என்று சரிபார்த்து உதவுவது போன்றது.',
    englishSimple:
      'Each AI company has usage guidelines about privacy, secrets, copyright, and safety. PolicyGuard checks a sample prompt against clear rules, flags potential risk (Low, Medium, or High), explains why, and suggests a safer wording.',
    englishAnalogy:
      'Simple example: Like a helpful proofreader who checks your letter for private details before you mail it—and links back to the official rule pages.',
    visualType: 'rules',
  },
  {
    number: 3,
    icon: Wallet,
    tamilTitle: 'AI பயன்படுத்துவதற்கான செலவுகளை எப்படிக் கண்காணிக்கிறது?',
    englishTitle: 'How does it track AI spending?',
    tamilSimple:
      'நிறுவனங்கள் AI-ஐ எவ்வளவு அதிகமாகப் பயன்படுத்துகிறதோ, அதற்கேற்ப கட்டணம் வசூலிக்கப்படுகிறது. எந்தக் குழு, எந்த AI நிறுவனத்திடம் எவ்வளவு செலவு செய்தது என்பதை மாதந்தோறும் தெளிவாகக் காட்டும். நாம் வைத்த எல்லையில் 50%, 75%, 90% தொட்டால் முன்கூட்டியே எச்சரிக்கை கொடுக்கும்.',
    tamilAnalogy:
      'எளிய உதாரணம்: வீட்டில் மின்சார மீட்டர் எவ்வளவு யூனிட் ஓடுகிறது என்று காட்டுவது போல, இது AI செலவு மீட்டர். (இது நிறுவனங்களின் அனுமதி பெற்ற API கணக்குகளுக்கு மட்டுமே வேலை செய்யும்.)',
    englishSimple:
      'Teams pay AI providers based on usage. PolicyGuard groups authorised API usage by provider, model, and project, and shows friendly alerts when spending passes 50%, 75%, or 90% of a monthly budget.',
    englishAnalogy:
      'Simple example: Like an electricity meter for a home or shop—giving early warnings before the monthly bill becomes a surprise.',
    visualType: 'meter',
  },
  {
    number: 4,
    icon: Bot,
    tamilTitle: 'AI Agents செய்யும் செயல்களை எப்படிக் கண்காணிக்க உதவுகிறது?',
    englishTitle: 'How does it help monitor AI Agents?',
    tamilSimple:
      'சில நவீன AI கருவிகள் (Agents) தாமாகவே கணினியில் கோப்புகளைப் படிக்கவும், மாற்றவும், கட்டளைகளை இயக்கவும் முடியும். அப்படிச் செய்யும்போது, ரகசிய கோப்புகளைத் தொட முயற்சித்தால் அல்லது அனுமதியற்ற இணையதளத்தைத் தொடர்பு கொண்டால், அதைக் கண்காணித்து “அனுமதி (Allow)”, “சரிபார் (Review)”, அல்லது “நிறுத்து (Block)” என்று முடிவு எடுக்க உதவும்.',
    tamilAnalogy:
      'எளிய உதாரணம்: வீட்டில் வேலை செய்ய வரும் புதிய உதவியாளரிடம் “இந்த அலமாரியை மட்டும் திறக்கலாம், பூட்டிய பெட்டியைத் தொடக்கூடாது” என்று சொல்வது போல.',
    englishSimple:
      'Modern coding agents can read files, edit code, install packages, and run commands. PolicyGuard logs what authorised agents try to do and helps teams review sensitive actions before allowing them.',
    englishAnalogy:
      'Simple example: Like setting clear house rules for a helpful assistant—knowing which rooms they can tidy and asking permission before touching anything sensitive.',
    visualType: 'guard',
  },
  {
    number: 5,
    icon: Users,
    tamilTitle: 'வாடிக்கையாளர்களுக்கு இது எவ்வாறு பயனளிக்கும்?',
    englishTitle: 'How does it benefit customers?',
    tamilSimple:
      'வாடிக்கையாளர்கள் ஒரே இடத்தில் மூன்று முக்கிய நன்மைகளைப் பெறுகிறார்கள்: (1) தனிப்பட்ட தகவல்கள் தவறாகப் பகிரப்படுவதைக் குறைக்கலாம், (2) தேவையற்ற AI செலவுகளைக் கட்டுப்படுத்தலாம், (3) தங்கள் குழுவில் யார் என்ன AI செயல் செய்தார்கள் என்ற தெளிவான கணக்கை (Report) வைத்திருக்கலாம்.',
    tamilAnalogy:
      'சுருக்கமாக: குழப்பம் இல்லாத பாதுகாப்பு, செலவு கட்டுப்பாடு, மற்றும் மன அமைதி.',
    englishSimple:
      'Customers gain three everyday outcomes in one workspace: fewer accidental secret or privacy leaks, clearer control over monthly API bills, and clean records for team reviews and client reporting.',
    englishAnalogy:
      'In short: Less guesswork, better budget visibility, and calmer day-to-day AI management.',
    visualType: 'benefits',
  },
  {
    number: 6,
    icon: IndianRupee,
    tamilTitle: 'இந்த நிறுவனத்தின் வருமானம் எவ்வாறு உருவாகும்?',
    englishTitle: 'How will this business generate revenue?',
    tamilSimple:
      'இது மாதாந்திர சந்தா (Monthly Subscription) முறையில் இயங்கும் ஒரு மென்பொருள் வணிகம். சிறிய பயனர்களுக்கு ₹499, வளரும் குழுக்களுக்கு ₹999, பெரிய நிறுவனங்களுக்கு ₹2,999 என்ற மாதக் கட்டணம் வைக்கலாம் என முதற்கட்டமாகத் திட்டமிடப்பட்டுள்ளது. (இவை விவாதத்திற்கான முன்மொழிவு விலைகள் மட்டுமே; வருமானமும் லாபமும் வேறு வேறு.)',
    tamilAnalogy:
      'எளிய உதாரணம்: மொபைல் ரீசார்ஜ் அல்லது டிவி சேனல் மாதக் கட்டணம் போல, வாடிக்கையாளர்கள் தேவைக்கு ஏற்ப மாதந்தோறும் கட்டணம் செலுத்துவார்கள்.',
    englishSimple:
      'PolicyGuard is designed as a monthly subscription SaaS product. Proposed discussion tiers are Starter (₹499/mo), Professional (₹999/mo), and Business (₹2,999/mo). Actual profit equals revenue minus hosting, support, and operating costs.',
    englishAnalogy:
      'Simple example: Like a monthly phone or broadband plan—simple recurring tiers based on team size and features.',
    visualType: 'revenue',
  },
  {
    number: 7,
    icon: Wrench,
    tamilTitle: 'ஆரம்ப முதலீடு மற்றும் செலவுகள் என்ன?',
    englishTitle: 'What are the initial investments and costs?',
    tamilSimple:
      'இது மென்பொருள் வணிகம் என்பதால் கடை வாடகை, இயந்திரங்கள் அல்லது பெரிய சரக்கு முதலீடு தேவையில்லை. ஆரம்பத்தில் கணினி, இணையம், இணையதளப் பெயர் (Domain), சிறிய Cloud Server வாடகை, மற்றும் சோதனைக்கான செலவுகள் மட்டுமே தேவை. முதலில் சிறிய அளவில் தொடங்கி, வாடிக்கையாளர்கள் அதிகரித்த பின்னரே செலவை உயர்த்தலாம்.',
    tamilAnalogy:
      'எளிய உதாரணம்: பெரிய தொழிற்சாலை கட்டுவதற்கு பதிலாக, ஒரு சிறிய மேசையில் இருந்து தயாரிப்பைச் சோதித்துத் தொடங்குவது போன்றது.',
    englishSimple:
      'Because this is software, it needs no shop rent or physical inventory. Early costs are lean: domain name, cloud hosting, database storage, testing API credits, basic legal/accounting setup, and founder time.',
    englishAnalogy:
      'Simple example: Start small from a laptop, prove that real customers want it, and expand expenses only as genuine demand grows.',
    visualType: 'costs',
  },
  {
    number: 8,
    icon: FlaskConical,
    tamilTitle: 'வெற்றிபெறுவதற்கு என்னென்ன சோதனைகள் தேவை?',
    englishTitle: 'What tests are needed to succeed?',
    tamilSimple:
      'முழு மென்பொருளையும் உருவாக்கும் முன் சில முக்கிய சோதனைகளைச் செய்ய வேண்டும்: (1) 10 முதல் 20 மென்பொருள் குழுக்களிடம் பேசி உண்மையில் அவர்களுக்கு இந்தப் பிரச்சினை உள்ளதா என்று கேட்பது, (2) இந்த மாதிரித் திரையைக் (Prototype) காட்டி கருத்துப் பெறுவது, (3) 3–5 குழுக்களுடன் சிறிய முன்னோட்டச் சோதனை (Pilot Test) நடத்துவது, (4) பணம் செலுத்தத் தயாராக உள்ளார்களா என்று உறுதி செய்வது.',
    tamilAnalogy:
      'எளிய உதாரணம்: புதிய உணவு வகை விற்பனை செய்யும் முன், முதலில் நண்பர்கள் மற்றும் வாடிக்கையாளர்களிடம் சுவை பார்த்துக் கருத்துக் கேட்பது போல.',
    englishSimple:
      'Before investing heavily, validate step-by-step: interview 10–20 developers and startups, demonstrate this prototype for feedback, run a small 3–5 team pilot with authorised test APIs, and confirm real willingness to pay.',
    englishAnalogy:
      'Simple example: Test the recipe with a small table of guests before opening a full restaurant.',
    visualType: 'tests',
  },
];

export function ExplainPolicyGuardPage() {
  const [index, setIndex] = useState(0);
  const [lang, setLang] = useState<'both' | 'ta' | 'en'>('both');
  const [imgFailed, setImgFailed] = useState(false);

  const slide = SLIDES[index];
  const Icon = slide.icon;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        setIndex((i) => Math.min(SLIDES.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        setIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const renderVisual = () => {
    if (slide.visualType === 'hero') {
      return (
        <div className="relative rounded-xl overflow-hidden border border-[#1C2942] bg-[#080E1C] h-56 sm:h-64">
          {!imgFailed ? (
            <img
              src={HERO_ILLUSTRATION}
              alt="Abstract sapphire shield illustrating safe AI pathways"
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-[#0B1730] to-[#171230]">
              <ShieldCheck className="h-16 w-16 text-blue-400" />
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#060B16]/85 via-transparent to-transparent" />
          <div className="absolute bottom-4 left-5 right-5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-200">
            <span className="font-medium">PolicyGuard · Understand. Monitor. Govern.</span>
            <span className="text-slate-300">OpenAI · Claude · Gemini</span>
          </div>
        </div>
      );
    }

    if (slide.visualType === 'rules') {
      return (
        <div className="rounded-xl border border-[#1C2942] bg-[#080E1C] p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
            <div className="flex-1 rounded-lg border border-[#243452] bg-[#0B1222] p-4">
              <p className="text-xs text-slate-400 font-tamil">1. நீங்கள் எழுதும் செய்தி</p>
              <p className="text-sm font-medium text-white mt-1">Your draft prompt</p>
              <p className="text-xs text-slate-400 mt-2">
                Contains phone number or password?
              </p>
            </div>
            <ArrowRight className="h-5 w-5 text-blue-400 shrink-0 self-center rotate-90 sm:rotate-0" />
            <div className="flex-1 rounded-lg border border-blue-500/40 bg-[#101C36] p-4">
              <p className="text-xs text-blue-300 font-tamil">2. PolicyGuard சரிபார்ப்பு</p>
              <p className="text-sm font-medium text-white mt-1">Rule check & hint</p>
              <p className="text-xs text-amber-300 mt-2 inline-flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5" />
                Medium risk detected
              </p>
            </div>
            <ArrowRight className="h-5 w-5 text-emerald-400 shrink-0 self-center rotate-90 sm:rotate-0" />
            <div className="flex-1 rounded-lg border border-emerald-500/35 bg-[#0C1F20] p-4">
              <p className="text-xs text-emerald-300 font-tamil">3. பாதுகாப்பான வடிவம்</p>
              <p className="text-sm font-medium text-white mt-1">Safer rewrite</p>
              <p className="text-xs text-emerald-300 mt-2 inline-flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Private info removed
              </p>
            </div>
          </div>
        </div>
      );
    }

    if (slide.visualType === 'meter') {
      return (
        <div className="rounded-xl border border-[#1C2942] bg-[#080E1C] p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300 font-tamil">மாத செலவு எச்சரிக்கை மீட்டர் (உதாரணம்)</span>
            <span className="font-mono tabular-nums text-white">Budget Alert Meter</span>
          </div>
          {[
            { pct: 50, color: 'bg-emerald-500', ta: '50% · சாதாரண தகவல்', en: 'Gentle reminder' },
            { pct: 75, color: 'bg-amber-500', ta: '75% · எச்சரிக்கை', en: 'Review usage' },
            { pct: 90, color: 'bg-red-500', ta: '90% · முக்கிய எச்சரிக்கை', en: 'Near monthly cap' },
          ].map((row) => (
            <div key={row.pct} className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-200 font-tamil">{row.ta}</span>
                <span className="text-slate-400">{row.en}</span>
              </div>
              <div className="h-3 rounded-full bg-[#142038] overflow-hidden">
                <div className={`h-full rounded-full ${row.color}`} style={{ width: `${row.pct}%` }} />
              </div>
            </div>
          ))}
        </div>
      );
    }

    if (slide.visualType === 'guard') {
      return (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 rounded-xl border border-[#1C2942] bg-[#080E1C] p-5">
          <div className="rounded-lg border border-emerald-500/30 bg-[#0B1222] p-4">
            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
            <p className="text-sm font-semibold text-white mt-2">Allow · அனுமதி</p>
            <p className="text-xs text-slate-400 mt-1 font-tamil">
              சாதாரண கோப்புகளைப் படிப்பது போன்ற பாதுகாப்பான செயல்.
            </p>
          </div>
          <div className="rounded-lg border border-amber-500/30 bg-[#0B1222] p-4">
            <AlertTriangle className="h-5 w-5 text-amber-400" />
            <p className="text-sm font-semibold text-white mt-2">Review · சரிபார்</p>
            <p className="text-xs text-slate-400 mt-1 font-tamil">
              புதிய மென்பொருள் நிறுவுவதற்கு முன் மனித ஒப்புதல்.
            </p>
          </div>
          <div className="rounded-lg border border-red-500/30 bg-[#0B1222] p-4">
            <Ban className="h-5 w-5 text-red-400" />
            <p className="text-sm font-semibold text-white mt-2">Block · நிறுத்து</p>
            <p className="text-xs text-slate-400 mt-1 font-tamil">
              பாஸ்வேர்டு அல்லது ரகசிய கோப்புகளைத் தொடுவதை நிறுத்தும்.
            </p>
          </div>
        </div>
      );
    }

    if (slide.visualType === 'benefits') {
      return (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 rounded-xl border border-[#1C2942] bg-[#080E1C] p-5">
          {[
            { icon: ShieldCheck, color: 'text-blue-400', ta: 'பாதுகாப்பு', en: 'Safer prompts', desc: 'Fewer accidental leaks' },
            { icon: Wallet, color: 'text-violet-400', ta: 'செலவு கட்டுப்பாடு', en: 'Cost clarity', desc: 'No sudden bill surprises' },
            { icon: BookOpen, color: 'text-emerald-400', ta: 'தெளிவான கணக்கு', en: 'Audit history', desc: 'Simple reports for teams' },
          ].map((b) => {
            const BIcon = b.icon;
            return (
              <div key={b.en} className="rounded-lg border border-[#1C2942] bg-[#0B1222] p-4">
                <BIcon className={`h-5 w-5 ${b.color}`} />
                <p className="text-sm font-semibold text-white mt-2 font-tamil">{b.ta}</p>
                <p className="text-xs text-slate-300 mt-0.5">{b.en}</p>
                <p className="text-xs text-slate-500 mt-1">{b.desc}</p>
              </div>
            );
          })}
        </div>
      );
    }

    if (slide.visualType === 'revenue') {
      return (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 rounded-xl border border-[#1C2942] bg-[#080E1C] p-5">
          {[
            { name: 'Starter', price: '₹499 / mo', ta: 'தனிநபர் / சிறிய தொடக்கம்' },
            { name: 'Professional', price: '₹999 / mo', ta: 'சிறு குழுக்கள் / Startups' },
            { name: 'Business', price: '₹2,999 / mo', ta: 'பெரிய அலுவலகக் குழுக்கள்' },
          ].map((t) => (
            <div key={t.name} className="rounded-lg border border-[#1C2942] bg-[#0B1222] p-4">
              <p className="text-xs text-slate-400">{t.name} (Proposed)</p>
              <p className="text-xl font-semibold font-mono tabular-nums text-white mt-1">
                {t.price}
              </p>
              <p className="text-xs text-slate-400 mt-1.5 font-tamil">{t.ta}</p>
            </div>
          ))}
        </div>
      );
    }

    if (slide.visualType === 'costs') {
      return (
        <div className="rounded-xl border border-[#1C2942] bg-[#080E1C] p-5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div className="rounded-lg border border-emerald-500/25 bg-[#0B1222] p-4">
            <p className="text-sm font-semibold text-emerald-300 font-tamil">தேவையான சிறிய செலவுகள்</p>
            <ul className="mt-2 space-y-1.5 text-slate-300">
              <li>• Domain & Cloud Server hosting</li>
              <li>• Database & testing API credits</li>
              <li>• Basic accounting / legal setup</li>
            </ul>
          </div>
          <div className="rounded-lg border border-[#1C2942] bg-[#0B1222] p-4">
            <p className="text-sm font-semibold text-slate-200 font-tamil">தேவையில்லாத பெரிய செலவுகள்</p>
            <ul className="mt-2 space-y-1.5 text-slate-400">
              <li>• No shop / warehouse rent</li>
              <li>• No physical inventory or shipping</li>
              <li>• No heavy machinery purchase</li>
            </ul>
          </div>
        </div>
      );
    }

    return (
      <div className="rounded-xl border border-[#1C2942] bg-[#080E1C] p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { step: '01', ta: 'கருத்து அறிதல்', en: 'Talk to 10–20 teams' },
            { step: '02', ta: 'மாதிரி காட்டுதல்', en: 'Demo this prototype' },
            { step: '03', ta: 'முன்னோட்ட சோதனை', en: '3–5 team pilot' },
            { step: '04', ta: 'கட்டண உறுதி', en: 'Confirm willingness to pay' },
          ].map((item) => (
            <div key={item.step} className="rounded-lg border border-[#1C2942] bg-[#0B1222] p-4">
              <span className="font-mono text-xs text-blue-400">{item.step}</span>
              <p className="text-sm font-semibold text-white mt-1.5 font-tamil">{item.ta}</p>
              <p className="text-xs text-slate-400 mt-1">{item.en}</p>
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Header & language switch */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-violet-400">
            Simple slideshow · Tamil & English · Keyboard arrows supported
          </p>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1">
            Explain PolicyGuard
          </h1>
          <p className="text-sm text-slate-400 mt-1 font-tamil">
            குடும்பத்தினர் மற்றும் புதிய பார்வையாளர்களுக்கு எளிய தமிழ் & ஆங்கில விளக்கம்
          </p>
        </div>

        <div
          className="inline-flex items-center p-1 rounded-lg bg-[#0B1222] border border-[#1C2942] self-start sm:self-auto"
          role="tablist"
          aria-label="Presentation language"
        >
          {[
            { id: 'ta', label: 'Tamil' },
            { id: 'en', label: 'English' },
            { id: 'both', label: 'Both' },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={lang === opt.id}
              onClick={() => setLang(opt.id as typeof lang)}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                lang === opt.id ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Slide Card */}
      <section className="rounded-2xl border border-[#1C2942] bg-[#0B1222] p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-[#101C36] border border-[#243452] flex items-center justify-center shrink-0">
              <Icon className="h-5 w-5 text-blue-400" aria-hidden="true" />
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              Slide {slide.number} of {SLIDES.length}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {SLIDES.map((s, idx) => (
              <button
                key={s.number}
                type="button"
                onClick={() => setIndex(idx)}
                aria-label={`Go to slide ${s.number}`}
                className={`h-2 rounded-full transition-all ${
                  idx === index ? 'w-7 bg-blue-500' : 'w-2 bg-[#233250] hover:bg-slate-500'
                }`}
              />
            ))}
          </div>
        </div>

        {/* Headings */}
        <div className="space-y-2">
          {(lang === 'both' || lang === 'ta') && (
            <h2 className="text-xl sm:text-2xl font-bold text-white leading-snug font-tamil">
              {slide.number}. {slide.tamilTitle}
            </h2>
          )}
          {(lang === 'both' || lang === 'en') && (
            <p
              className={`${
                lang === 'en' ? 'text-xl sm:text-2xl font-bold text-white' : 'text-base font-medium text-blue-300'
              } leading-snug`}
            >
              {lang === 'en' ? `${slide.number}. ` : ''}
              {slide.englishTitle}
            </p>
          )}
        </div>

        {/* Visual Explanation */}
        {renderVisual()}

        {/* Simple Prose Body */}
        <div
          className={`grid grid-cols-1 ${
            lang === 'both' ? 'md:grid-cols-2' : ''
          } gap-6 pt-2`}
        >
          {(lang === 'both' || lang === 'ta') && (
            <div className="space-y-3 font-tamil">
              <p className="text-[15.5px] sm:text-[16px] text-slate-100 leading-[1.8]">
                {slide.tamilSimple}
              </p>
              <p className="text-[13.5px] text-blue-200/90 leading-[1.7] pt-3 border-t border-[#17233A]">
                {slide.tamilAnalogy}
              </p>
            </div>
          )}

          {(lang === 'both' || lang === 'en') && (
            <div className="space-y-3">
              <p className="text-[15px] text-slate-200 leading-[1.75]">{slide.englishSimple}</p>
              <p className="text-[13.5px] text-slate-400 leading-[1.65] pt-3 border-t border-[#17233A]">
                {slide.englishAnalogy}
              </p>
            </div>
          )}
        </div>

        {/* Slide Controls */}
        <div className="flex items-center justify-between gap-4 pt-6 border-t border-[#17233A]">
          <button
            type="button"
            disabled={index === 0}
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[#243452] bg-[#080E1C] text-sm font-medium text-slate-200 hover:bg-[#10192D] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Previous</span>
          </button>

          <span className="hidden sm:inline text-xs text-slate-500">
            Use Previous / Next or arrow keys to navigate
          </span>

          <button
            type="button"
            disabled={index === SLIDES.length - 1}
            onClick={() => setIndex((i) => Math.min(SLIDES.length - 1, i + 1))}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
          >
            <span>Next</span>
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </section>

      {/* Quick Slide Index */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {SLIDES.map((s, idx) => (
          <button
            key={s.number}
            type="button"
            onClick={() => setIndex(idx)}
            className={`text-left p-3.5 rounded-xl border transition-colors ${
              idx === index
                ? 'border-blue-500/60 bg-[#101C36] text-white'
                : 'border-[#1C2942] bg-[#0B1222] text-slate-400 hover:bg-[#10192D] hover:text-slate-200'
            }`}
          >
            <p className="text-[11px] font-mono tabular-nums text-blue-400">0{s.number}</p>
            <p className="text-xs font-medium mt-1 font-tamil line-clamp-2 leading-snug">
              {lang === 'en' ? s.englishTitle : s.tamilTitle}
            </p>
          </button>
        ))}
      </section>
    </div>
  );
}
