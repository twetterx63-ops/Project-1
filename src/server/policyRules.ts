// Re-export shared deterministic policy rules so server routes and existing tests
// stay 100% compatible while enabling browser-local checks with zero duplication.
export * from '../shared/intelligence/policyRules.ts';
