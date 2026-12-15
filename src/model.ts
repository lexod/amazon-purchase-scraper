import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Item = {
    name: string;
    asin: string | null;
    quantity: number | null;
    unitPrice: number | null;
    price: number | null;
    category: string;
    refunded: boolean;
    estimatedTax: number | null;
    estimatedTotal: number | null
};
export type Order = {
    id: string;
    date: string;
    total: number | null;
    netTotal: number | null;
    refunds: number | null;
    subtotal: number | null;
    taxes: number | null;
    shipping: number | null;
    discounts: number | null;
    paymentMethods: string[];
    matchingItems: Item[];
    items: Item[];
    matchingItemsTotal: number | null
};

export type Taxonomy = Record<string, string[]>;

export const money = (s: string): number | null => {
    const m = s.match(/(-?)\s*\$\s*([\d,]+\.\d{2})/);
    return m ? Math.round(Number(m[2].replaceAll(',', '')) * 100) * (m[1] ? -1 : 1) : null
};
export const dollars = (n: number | null) => n === null ? null : n / 100;

export function sum(ns: (number | null)[]): number | null {
    return ns.some(n => n === null) ? null : ns.reduce<number>((a, n) => a + (n ?? 0), 0)
}

export function field(text: string, labels: string): number | null {
    const m = text.match(new RegExp('(?:^|\\n)\\s*(?:' + labels + ')\\s*:?\\s*(-?\\s*\\$[\\d,]+\\.\\d{2})', 'i'));
    return m ? money(m[1]) : null;
}

/** Sum absolute "Refund Total" / similar lines from order-detail text (cents). */
export function refundTotal(text: string): number {
    let total = 0;
    for (const m of text.matchAll(/(?:^|\n)\s*(?:Refund Total|Refund amount|Total refund(?:ed)?)\s*:?\s*(-?\s*\$[\d,]+\.\d{2})/gi)) {
        const v = money(m[1]);
        if (v !== null) total += Math.abs(v);
    }
    return total;
}

function escapeRe(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function loadTaxonomy(path: string, required: boolean): Taxonomy {
    let raw: string;
    try {
        raw = readFileSync(path, 'utf8');
    } catch (e) {
        if (!required && (e as NodeJS.ErrnoException).code === 'ENOENT') return {};
        throw e;
    }
    const data = JSON.parse(raw) as unknown;
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error(`Invalid taxonomy file: ${path}`);
    const out: Taxonomy = {};
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
        const name = key.trim().toLowerCase();
        if (!name) continue;
        if (!Array.isArray(value) || value.some((w) => typeof w !== 'string')) {
            throw Error(`Taxonomy "${name}" in ${path} must be an array of strings`);
        }
        out[name] = value.map((w) => w.trim()).filter(Boolean);
    }
    return out;
}

/** Merge base + override: keyword lists are concatenated (deduped); override may add new categories. */
export function mergeTaxonomies(base: Taxonomy, override: Taxonomy): Taxonomy {
    const keys = [...Object.keys(base), ...Object.keys(override).filter((k) => !(k in base))];
    const out: Taxonomy = {};
    for (const key of keys) {
        out[key] = [...new Set([...(base[key] ?? []), ...(override[key] ?? [])])];
    }
    return out;
}

export function buildCategoryRules(tax: Taxonomy): [string, RegExp][] {
    return Object.entries(tax).map(([name, words]) => {
        if (!words.length) return [name, /(?!)/] as [string, RegExp];
        return [name, new RegExp(`\\b(?:${words.map(escapeRe).join('|')})\\b`, 'i')];
    });
}

const root = process.cwd();
const baseTaxonomy = loadTaxonomy(join(root, 'taxonomies.json'), true);
const overrideTaxonomy = loadTaxonomy(join(root, 'taxonomies.override.json'), false);
export const taxonomy = mergeTaxonomies(baseTaxonomy, overrideTaxonomy);
const categoryRules = buildCategoryRules(taxonomy);

export function category(name: string): string {
    return categoryRules.find(([, r]) => r.test(name))?.[0] ?? 'unknown';
}

export function allocateTax(items: Item[], tax: number | null, subtotal: number | null) {
    const prices = items.map(i => i.price);
    const total = sum(prices);
    if (tax === null || total === null || subtotal === null || total !== subtotal || total < 0 || items.some(i => (i.price ?? 0) < 0)) return;
    if (total === 0 && tax !== 0) return;
    const raw = items.map(i => total ? tax * i.price! / total : 0);
    const cents = raw.map(Math.floor);
    let remainder = tax - cents.reduce((a, b) => a + b, 0);
    const ranked = raw.map((v, i) => ({i, r: v - cents[i]})).sort((a, b) => b.r - a.r);
    for (const {i} of ranked) {
        if (remainder <= 0) break;
        cents[i]++;
        remainder--;
    }
    items.forEach((item, i) => {
        item.estimatedTax = cents[i];
        item.estimatedTotal = item.price! + cents[i]
    });
}

export function serialize(o: Order) {
    const item = (i: Item) => ({
        name: i.name,
        asin: i.asin,
        quantity: i.quantity,
        unitPrice: dollars(i.unitPrice),
        price: dollars(i.price),
        category: i.category,
        refunded: i.refunded,
        estimatedTax: dollars(i.estimatedTax),
        estimatedTotal: dollars(i.estimatedTotal)
    });
    return {
        id: o.id,
        date: o.date,
        total: dollars(o.total),
        refunds: dollars(o.refunds),
        netTotal: dollars(o.netTotal),
        subtotal: dollars(o.subtotal),
        taxes: dollars(o.taxes),
        shipping: dollars(o.shipping),
        discounts: dollars(o.discounts),
        paymentMethods: o.paymentMethods,
        matchingItemsTotal: dollars(o.matchingItemsTotal),
        matchingItems: o.matchingItems.map(item),
        items: o.items.map(item)
    };
}
