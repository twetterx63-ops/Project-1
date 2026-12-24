import { useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { Info, Check, ChevronDown, ChevronUp, Calculator } from 'lucide-react';
import { formatINR, formatNumber } from '../../utils/format';

const PLANS = [
  {
    id: 'starter',
    name: 'Starter',
    audience: 'For solo developers & freelancers',
    price: 499,
    features: [
      'Basic policy checks (demo rule library)',
      'Limited API usage analytics',
      'One workspace',
    ],
  },
  {
    id: 'professional',
    name: 'Professional',
    audience: 'For growing startups & small teams',
    price: 999,
    highlighted: true,
    features: [
      'Advanced policy intelligence',
      'API cost analytics & budget alerts',
      'Multiple projects',
      'Basic agent governance',
    ],
  },
  {
    id: 'business',
    name: 'Business',
    audience: 'For organisations & agencies',
    price: 2999,
    features: [
      'Team workspaces',
      'Governance rules & review workflows',
      'Activity reporting & CSV exports',
      'Higher usage allowance',
    ],
  },
];

const MILESTONE_COUNTS = [10, 50, 100, 500, 1000];
const ANNUAL_DISCOUNT_MULTIPLIER = 0.8; // 20% off
const GST_RATE = 0.18; // 18% GST

function formatCustomerCount(count: number): string {
  return `${formatNumber(count)} ${count === 1 ? 'customer' : 'customers'}`;
}

export function BusinessModelPage() {
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  const [includeGst, setIncludeGst] = useState(false);

  const [customers, setCustomers] = useState(100);
  const [starterShare, setStarterShare] = useState(50);
  const [proShare, setProShare] = useState(35);
  const [showRoundingTip, setShowRoundingTip] = useState(false);

  // Collapsible Rough Cost & Net Margin Estimator
  const [estimatorOpen, setEstimatorOpen] = useState(false);
  const [cloudHostingCost, setCloudHostingCost] = useState(8000);
  const [gatewayFeePct, setGatewayFeePct] = useState(2.0);
  const [supportMarketingCost, setSupportMarketingCost] = useState(25000);

  // Business share balances the remaining percentage
  const businessShare = Math.max(0, 100 - starterShare - proShare);
  const priceMultiplier = billingCycle === 'annual' ? ANNUAL_DISCOUNT_MULTIPLIER : 1;

  const getEffectiveUnitPrice = (basePrice: number) => Math.round(basePrice * priceMultiplier);

  const calcRevenueFor = (totalCustomers: number) => {
    const starterPrice = getEffectiveUnitPrice(499);
    const proPrice = getEffectiveUnitPrice(999);
    const businessPrice = getEffectiveUnitPrice(2999);

    const starterCount = Math.round((totalCustomers * starterShare) / 100);
    const proCount = Math.round((totalCustomers * proShare) / 100);
    const businessCount = Math.max(0, totalCustomers - starterCount - proCount);

    // Ex-GST subscription revenue (GST is a pass-through tax, never counted as revenue)
    const monthly =
      starterCount * starterPrice +
      proCount * proPrice +
      businessCount * businessPrice;

    // Align blended ARPU exactly with the rounded customer counts above
    const blendedArpu = totalCustomers > 0 ? Math.round(monthly / totalCustomers) : 0;

    return {
      totalCustomers,
      starterCount,
      proCount,
      businessCount,
      blendedArpu,
      monthly,
      annual: monthly * 12,
    };
  };

  const current = calcRevenueFor(customers);

  const milestones = MILESTONE_COUNTS.map((count) => {
    const data = calcRevenueFor(count);
    return {
      label: formatCustomerCount(count),
      count,
      monthly: data.monthly,
      annual: data.annual,
    };
  });

  // Rough cost & net margin calculation (monthly ex-GST revenue basis)
  const gatewayFeeAmount = Math.round((current.monthly * gatewayFeePct) / 100);
  const totalEstimatedCosts = cloudHostingCost + gatewayFeeAmount + supportMarketingCost;
  const estimatedNetMargin = current.monthly - totalEstimatedCosts;
  const netMarginPct =
    current.monthly > 0 ? ((estimatedNetMargin / current.monthly) * 100).toFixed(1) : '0.0';

  const handleStarterChange = (value: number) => {
    const capped = Math.min(100, Math.max(0, value));
    setStarterShare(capped);
    if (capped + proShare > 100) {
      setProShare(100 - capped);
    }
  };

  const handleProChange = (value: number) => {
    const capped = Math.min(100 - starterShare, Math.max(0, value));
    setProShare(capped);
  };

  return (
    <div className="space-y-6">
      {/* Header + Billing & GST Toggles */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-amber-400">
            Proposed pricing for discussion · Not final commercial offers
          </p>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1">
            Business Model & Revenue Calculator
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-3xl">
            Explore illustrative subscription tiers and model hypothetical monthly recurring revenue
            across different customer counts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Monthly / Annual (20% off) toggle */}
          <div
            className="inline-flex items-center p-1 rounded-lg bg-[#20242D] border border-[#353B46]"
            role="tablist"
            aria-label="Billing cycle"
          >
            <button
              type="button"
              role="tab"
              aria-selected={billingCycle === 'monthly'}
              onClick={() => setBillingCycle('monthly')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                billingCycle === 'monthly'
                  ? 'bg-[#1A2945] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={billingCycle === 'annual'}
              onClick={() => setBillingCycle('annual')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                billingCycle === 'annual'
                  ? 'bg-[#1A2945] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Annual (20% off)
            </button>
          </div>

          {/* +18% GST toggle */}
          <button
            type="button"
            role="switch"
            aria-checked={includeGst}
            onClick={() => setIncludeGst((v) => !v)}
            className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
              includeGst
                ? 'border-blue-500/60 bg-blue-500/15 text-blue-200'
                : 'border-[#353B46] bg-[#20242D] text-slate-300 hover:text-white'
            }`}
          >
            <span
              className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-sm border ${
                includeGst
                  ? 'border-blue-400 bg-blue-500 text-white'
                  : 'border-slate-500 bg-transparent'
              }`}
              aria-hidden="true"
            >
              {includeGst && <Check className="h-2.5 w-2.5" />}
            </span>
            <span>+18% GST</span>
          </button>
        </div>
      </div>

      {/* Pricing cards */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {PLANS.map((plan) => {
          const exGstMonthly = getEffectiveUnitPrice(plan.price);
          const gstMonthly = Math.round(exGstMonthly * GST_RATE);
          const displayedMonthly = includeGst ? exGstMonthly + gstMonthly : exGstMonthly;
          const yearlyTotal = displayedMonthly * 12;

          return (
            <div
              key={plan.id}
              className={`rounded-xl border p-6 flex flex-col justify-between ${
                plan.highlighted
                  ? 'border-blue-500/60 bg-[#0F1B33]'
                  : 'border-[#353B46] bg-[#20242D]'
              }`}
            >
              <div>
                <p className="text-xs text-slate-400">{plan.audience}</p>
                <div className="flex items-baseline justify-between gap-2 mt-1">
                  <h2 className="text-lg font-semibold text-white">{plan.name}</h2>
                  {billingCycle === 'annual' && (
                    <span className="text-[11px] font-medium text-emerald-400 whitespace-nowrap">
                      Save 20%
                    </span>
                  )}
                </div>

                <div className="flex items-baseline gap-1.5 mt-4">
                  <span className="text-3xl font-semibold font-mono tabular-nums text-white">
                    {formatINR(displayedMonthly)}
                  </span>
                  <span className="text-xs text-slate-400">/ month (proposed)</span>
                </div>

                <div className="mt-1.5 space-y-0.5 text-[11.5px] text-slate-400 font-mono tabular-nums">
                  {billingCycle === 'annual' ? (
                    <p>
                      Billed {formatINR(yearlyTotal)}/yr · Base {formatINR(plan.price)}/mo
                    </p>
                  ) : (
                    <p>Billed monthly</p>
                  )}
                  <p className="text-slate-500">
                    {includeGst
                      ? `Includes 18% GST (${formatINR(gstMonthly)}/mo tax on ${formatINR(exGstMonthly)})`
                      : 'Excludes 18% GST'}
                  </p>
                </div>

                <ul className="mt-5 pt-5 border-t border-[#353B46] space-y-2.5 text-[13px] text-slate-300">
                  {plan.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2.5">
                      <Check className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <p className="mt-6 pt-3 border-t border-[#353B46]/70 text-[11.5px] text-slate-500">
                Illustrative plan for product discussion only
              </p>
            </div>
          );
        })}
      </section>

      {/* Interactive Calculator */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-5 rounded-xl border border-[#353B46] bg-[#20242D] p-5 space-y-6">
          <div className="pb-4 border-b border-[#2E3440]">
            <h2 className="text-[15px] font-semibold text-white">Interactive Revenue Calculator</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Ex-GST subscription revenue ({billingCycle === 'annual' ? 'Annual 20% discount applied' : 'Monthly list prices'})
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="pg-cust-range" className="text-slate-300 font-medium">
                Paying customers (hypothetical)
              </label>
              <span className="font-mono tabular-nums text-white text-sm font-semibold">
                {formatCustomerCount(customers)}
              </span>
            </div>
            <input
              id="pg-cust-range"
              type="range"
              min={1}
              max={1000}
              step={1}
              value={customers}
              onChange={(e) => setCustomers(Number(e.target.value))}
              className="w-full accent-blue-500"
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {[1, ...MILESTONE_COUNTS].map((count) => (
                <button
                  key={count}
                  type="button"
                  onClick={() => setCustomers(count)}
                  className={`px-2.5 py-1 rounded-md text-xs font-mono tabular-nums border transition-colors ${
                    customers === count
                      ? 'border-blue-500/70 bg-[#282D38] text-white'
                      : 'border-[#353B46] bg-[#171A21] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {count}
                </button>
              ))}
            </div>
          </div>

          {/* Plan mix sliders */}
          <div className="space-y-4 pt-4 border-t border-[#2E3440]">
            <p className="text-xs font-medium text-slate-300">Assumed plan mix</p>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-slate-400">
                  Starter ({formatINR(getEffectiveUnitPrice(499))}/mo)
                </span>
                <span className="font-mono tabular-nums text-white">
                  {starterShare}% · {formatCustomerCount(current.starterCount)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={starterShare}
                onChange={(e) => handleStarterChange(Number(e.target.value))}
                aria-label="Starter plan percentage"
                className="w-full accent-blue-500"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-slate-400">
                  Professional ({formatINR(getEffectiveUnitPrice(999))}/mo)
                </span>
                <span className="font-mono tabular-nums text-white">
                  {proShare}% · {formatCustomerCount(current.proCount)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100 - starterShare}
                value={proShare}
                onChange={(e) => handleProChange(Number(e.target.value))}
                aria-label="Professional plan percentage"
                className="w-full accent-violet-500"
              />
            </div>

            <div className="flex justify-between text-xs pt-1">
              <span className="text-slate-400">
                Business ({formatINR(getEffectiveUnitPrice(2999))}/mo, remainder)
              </span>
              <span className="font-mono tabular-nums text-emerald-300">
                {businessShare}% · {formatCustomerCount(current.businessCount)}
              </span>
            </div>
          </div>

          {/* Current projection output */}
          <div className="pt-4 border-t border-[#2E3440] grid grid-cols-2 gap-4">
            <div>
              <p className="text-[11.5px] text-slate-400">Illustrative monthly revenue</p>
              <p className="text-2xl font-semibold font-mono tabular-nums text-white mt-1">
                {formatINR(current.monthly)}
              </p>
            </div>
            <div>
              <p className="text-[11.5px] text-slate-400">Annualised (×12)</p>
              <p className="text-2xl font-semibold font-mono tabular-nums text-blue-300 mt-1">
                {formatINR(current.annual)}
              </p>
            </div>
            <div className="col-span-2 relative flex items-center gap-1.5 text-xs text-slate-400">
              <span>
                Blended average per customer (rounded mix):{' '}
                <span className="font-mono tabular-nums text-slate-200">
                  {formatINR(current.blendedArpu)}
                </span>{' '}
                / month
              </span>
              <button
                type="button"
                onClick={() => setShowRoundingTip((v) => !v)}
                onBlur={() => setShowRoundingTip(false)}
                aria-label="Explain percentage rounding"
                className="text-slate-400 hover:text-blue-300 transition-colors p-0.5 shrink-0"
              >
                <Info className="h-3.5 w-3.5" />
              </button>
              {showRoundingTip && (
                <div
                  role="tooltip"
                  className="absolute bottom-full left-0 mb-2 w-72 rounded-lg border border-[#3F4654] bg-[#0E172A] px-3 py-2 text-[11.5px] text-slate-300 shadow-lg shadow-black/50 z-20 leading-relaxed"
                >
                  Customer counts per plan are rounded to whole numbers ({current.starterCount} Starter,{' '}
                  {current.proCount} Pro, {current.businessCount} Business). Blended average equals
                  total monthly revenue divided by {formatCustomerCount(customers)}.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Milestones chart & table */}
        <div className="xl:col-span-7 rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col justify-between space-y-5">
          <div>
            <div className="pb-4 border-b border-[#2E3440]">
              <h2 className="text-[15px] font-semibold text-white">
                Illustrative Monthly Revenue Milestones
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Ex-GST using {starterShare}% / {proShare}% / {businessShare}% mix ({billingCycle})
              </p>
            </div>

            <div className="h-60 w-full mt-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={milestones} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#18243B" vertical={false} />
                  <XAxis dataKey="count" stroke="#64748B" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis
                    stroke="#64748B"
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) =>
                      v >= 100000 ? `₹${(v / 100000).toFixed(1)}L` : `₹${(v / 1000).toFixed(0)}k`
                    }
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E172A',
                      border: '1px solid #3F4654',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#F1F5F9',
                    }}
                    formatter={(val: unknown) => [formatINR(Number(val)), 'Hypothetical MRR (ex-GST)']}
                    labelFormatter={(label) => formatCustomerCount(Number(label))}
                  />
                  <Bar dataKey="monthly" fill="#3B82F6" radius={[4, 4, 0, 0]} barSize={38} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="overflow-x-auto border-t border-[#2E3440] pt-2">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#2E3440] text-xs font-medium text-slate-400">
                  <th className="py-2.5 px-3">Customer milestone</th>
                  <th className="py-2.5 px-3 text-right">Monthly revenue</th>
                  <th className="py-2.5 px-3 text-right">Annualised revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2E3440] text-[13px] font-mono tabular-nums">
                {milestones.map((row) => (
                  <tr
                    key={row.count}
                    onClick={() => setCustomers(row.count)}
                    className={`cursor-pointer transition-colors ${
                      row.count === customers ? 'bg-[#282D38] text-white' : 'hover:bg-[#252A35]/80 text-slate-300'
                    }`}
                  >
                    <td className="py-2.5 px-3 font-sans font-medium">{row.label}</td>
                    <td className="py-2.5 px-3 text-right text-white">{formatINR(row.monthly)}</td>
                    <td className="py-2.5 px-3 text-right text-slate-400">{formatINR(row.annual)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Collapsible Rough Cost & Net Margin Estimator */}
      <section className="rounded-xl border border-[#353B46] bg-[#20242D] overflow-hidden">
        <button
          type="button"
          onClick={() => setEstimatorOpen((v) => !v)}
          aria-expanded={estimatorOpen}
          className="w-full flex items-center justify-between gap-4 px-5 py-4 text-left hover:bg-[#252A35]/70 transition-colors"
        >
          <div className="flex items-start gap-3">
            <Calculator className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold text-white">
                Revenue is not profit — Rough Cost &amp; Net Margin Estimator
              </p>
              <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                Explore how cloud hosting, payment gateway fees, and support/marketing costs affect
                illustrative monthly margins at {formatCustomerCount(customers)}.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 shrink-0 whitespace-nowrap">
            <span>{estimatorOpen ? 'Hide' : 'Estimate'}</span>
            {estimatorOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </span>
        </button>

        {estimatorOpen && (
          <div className="px-5 pb-5 pt-4 border-t border-[#2E3440] grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 space-y-5">
              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <label htmlFor="pg-cost-cloud" className="text-slate-300 font-medium">
                    Cloud hosting &amp; infrastructure (demo)
                  </label>
                  <span className="font-mono tabular-nums text-white">
                    {formatINR(cloudHostingCost)} / mo
                  </span>
                </div>
                <input
                  id="pg-cost-cloud"
                  type="range"
                  min={1000}
                  max={150000}
                  step={1000}
                  value={cloudHostingCost}
                  onChange={(e) => setCloudHostingCost(Number(e.target.value))}
                  className="w-full accent-blue-500"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <label htmlFor="pg-cost-gateway" className="text-slate-300 font-medium">
                    Payment gateway fee (%)
                  </label>
                  <span className="font-mono tabular-nums text-white">
                    {gatewayFeePct.toFixed(1)}% ({formatINR(gatewayFeeAmount)} / mo)
                  </span>
                </div>
                <input
                  id="pg-cost-gateway"
                  type="range"
                  min={0.5}
                  max={5}
                  step={0.1}
                  value={gatewayFeePct}
                  onChange={(e) => setGatewayFeePct(Number(e.target.value))}
                  className="w-full accent-violet-500"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <label htmlFor="pg-cost-support" className="text-slate-300 font-medium">
                    Support &amp; marketing costs (demo)
                  </label>
                  <span className="font-mono tabular-nums text-white">
                    {formatINR(supportMarketingCost)} / mo
                  </span>
                </div>
                <input
                  id="pg-cost-support"
                  type="range"
                  min={0}
                  max={250000}
                  step={2500}
                  value={supportMarketingCost}
                  onChange={(e) => setSupportMarketingCost(Number(e.target.value))}
                  className="w-full accent-amber-500"
                />
              </div>
            </div>

            <div className="lg:col-span-5 rounded-lg border border-[#353B46] bg-[#171A21] p-4 flex flex-col justify-between space-y-3">
              <div className="space-y-2.5 text-xs">
                <div className="flex justify-between text-slate-300">
                  <span>Hypothetical gross revenue (ex-GST)</span>
                  <span className="font-mono tabular-nums text-white">{formatINR(current.monthly)}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Cloud hosting</span>
                  <span className="font-mono tabular-nums">-{formatINR(cloudHostingCost)}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Payment gateway ({gatewayFeePct.toFixed(1)}%)</span>
                  <span className="font-mono tabular-nums">-{formatINR(gatewayFeeAmount)}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Support &amp; marketing</span>
                  <span className="font-mono tabular-nums">-{formatINR(supportMarketingCost)}</span>
                </div>
                <div className="pt-2.5 border-t border-[#353B46] flex justify-between text-sm font-semibold">
                  <span className="text-white">Est. monthly net margin</span>
                  <span
                    className={`font-mono tabular-nums ${
                      estimatedNetMargin >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {formatINR(estimatedNetMargin)} ({netMarginPct}%)
                  </span>
                </div>
              </div>

              <p className="text-[11px] text-slate-500 leading-relaxed pt-2 border-t border-[#2E3440]">
                Rough illustrative estimate only—excludes team salaries, income taxes, refunds,
                churn, and legal/compliance costs. Not guaranteed profit or financial advice.
              </p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
