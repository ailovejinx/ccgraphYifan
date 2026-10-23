import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const pricingPath = fileURLToPath(new URL('../config/pricing.json', import.meta.url));
const pricing = JSON.parse(readFileSync(pricingPath, 'utf8'));

export function applyJdPricing(data) {
  const entries = data.daily ?? data.weekly ?? data.monthly;
  const otherModels = new Map();
  let totalCost = 0;
  for (const entry of entries) {
    let entryCost = 0;
    for (const model of entry.modelBreakdowns ?? []) {
      const name = model.modelName;
      const version = /^gpt-6\.1(?:-|$)/i.test(name) ? '6.1'
        : /^gpt-6(?:\.0)?(?:-|$)/i.test(name) ? '6.0' : undefined;
      const rates = pricing.perMillionTokens[name.toLowerCase()] ?? pricing.perMillionTokens[version];
      if (rates) {
        model.cost = Object.entries(rates).reduce(
          (cost, [field, rate]) => cost + (model[field] ?? 0) * rate / 1_000_000, 0,
        );
        entryCost += model.cost;
      } else {
        otherModels.set(name, (otherModels.get(name) ?? 0) + (model.cost ?? 0));
        model.cost = 0;
      }
    }
    entry.totalCost = entryCost;
    totalCost += entryCost;
  }
  data.totals.totalCost = totalCost;
  data.jdPricing = {
    currency: pricing.currency,
    otherModels: Array.from(otherModels, ([modelName, costUSD]) => ({ modelName, costUSD })),
  };
  return data;
}
