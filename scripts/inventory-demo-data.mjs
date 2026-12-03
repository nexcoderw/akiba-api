import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const start = '2026-01-01';
const startDay = Date.parse(start);
const millisecondsPerDay = 86_400_000;
const kigaliOffsetMilliseconds = 7_200_000;
const namespace = 'akiba-inventory-demo-2026-v1';
const branches = ['demo-central', 'demo-east', 'demo-west'];
const families = [
	{ name: 'Arabica coffee', unit: 'kg', price: 9200, shelfLife: 90 },
	{ name: 'White rice', unit: 'kg', price: 1700, shelfLife: 180 },
	{ name: 'Black tea', unit: 'box', price: 2200, shelfLife: 120 },
	{ name: 'Fruit juice', unit: 'bottle', price: 1400, shelfLife: 30 },
	{ name: 'Roasted peanuts', unit: 'bag', price: 1600, shelfLife: 45 },
	{ name: 'Dish soap', unit: 'bottle', price: 2500, shelfLife: null },
	{ name: 'Paper towels', unit: 'pack', price: 2900, shelfLife: null },
	{ name: 'Storage container', unit: 'piece', price: 4500, shelfLife: null },
	{ name: 'Cotton cloth', unit: 'pack', price: 3800, shelfLife: null },
	{ name: 'Refill pouch', unit: 'piece', price: 2600, shelfLife: null },
];

/**
 * @typedef {object} Product
 * @property {string} sku
 * @property {'product'} kind
 * @property {string} name
 * @property {string} unit
 * @property {string} price
 * @property {'RWF'} currency
 * @property {string} createdAt
 */
/**
 * @typedef {object} Movement
 * @property {string} operationId
 * @property {string} sku
 * @property {'receipt' | 'issue'} kind
 * @property {string} branch
 * @property {string} occurredAt
 * @property {string} reason
 * @property {number} units
 * @property {string | null} expiresOn
 */
/** @typedef {{sku: string, branch: string, onHand: number, lots: Map<string, number>}} Balance */
/** @typedef {{receipts: number, issues: number}} MovementCounts */

/** @param {string} date */
function dayNumber(date) {
	const day = Date.parse(`${date}T00:00:00Z`);
	if (!/^2026-\d{2}-\d{2}$/u.test(date) || !Number.isFinite(day) || dayString(day) !== date) {
		throw new Error('The end date must be a valid 2026 calendar date in YYYY-MM-DD format.');
	}
	return day;
}

/** @param {number} day */
function dayString(day) {
	return new Date(day).toISOString().slice(0, 10);
}

/** @param {number} offset @param {number} hour */
function kigaliTimestamp(offset, hour) {
	return new Date(
		startDay + offset * millisecondsPerDay + hour * 3_600_000 - kigaliOffsetMilliseconds,
	).toISOString();
}

/** @param {string} timestamp */
function kigaliDay(timestamp) {
	return dayString(Date.parse(timestamp) + kigaliOffsetMilliseconds);
}

/** @param {string} key */
function operationId(key) {
	const hash = createHash('sha256').update(`${namespace}:${key}`).digest('hex');
	return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** @param {number} units */
function decimalQuantity(units) {
	return (units / 1000).toFixed(3);
}

/** @param {MovementCounts} counts @param {Movement} movement */
function countMovement(counts, movement) {
	if (movement.kind === 'receipt') counts.receipts += 1;
	else counts.issues += 1;
}

/** @param {Balance} balance @param {Movement} movement */
function applyMovement(balance, movement) {
	if (movement.kind === 'receipt') {
		balance.onHand += movement.units;
		if (movement.expiresOn !== null) {
			const previous = balance.lots.get(movement.expiresOn) ?? 0;
			balance.lots.set(movement.expiresOn, previous + movement.units);
		}
		return;
	}

	const day = kigaliDay(movement.occurredAt);
	let remaining = movement.units;
	let undated = balance.onHand;
	const datedLots = [...balance.lots.entries()].sort(([a], [b]) => a.localeCompare(b));
	for (const [expiresOn, units] of datedLots) {
		undated -= units;
		if (expiresOn < day || remaining === 0) continue;
		const used = Math.min(remaining, units);
		balance.lots.set(expiresOn, units - used);
		remaining -= used;
	}
	if (remaining > undated) throw new Error('Generated stock issue exceeds usable stock.');
	balance.onHand -= movement.units;
}

/**
 * Generate a deterministic dataset and replay it without loading any environment files.
 * @param {string} through
 */
export function generateInventoryDemo(through) {
	const days = (dayNumber(through) - startDay) / millisecondsPerDay + 1;
	if (days < 44) {
		throw new Error('The dataset needs at least 44 calendar days for four stock cycles.');
	}
	/** @type {Product[]} */
	const products = [];
	/** @type {Movement[]} */
	const movements = [];

	for (let index = 0; index < 250; index += 1) {
		const family = families[index % families.length];
		if (!family) throw new Error('Missing product family.');
		const sku = `DEMO-${String(index + 1).padStart(4, '0')}`;
		const assortmentNumber = String(Math.floor(index / families.length) + 1);
		products.push({
			sku,
			kind: 'product',
			name: `${family.name} · Assortment ${assortmentNumber}`,
			unit: family.unit,
			price: (family.price + (index % 5) * 50).toFixed(2),
			currency: 'RWF',
			createdAt: kigaliTimestamp(0, 7),
		});

		for (let cycle = 0; cycle < 4; cycle += 1) {
			const branch = branches[(index + (cycle % 2)) % branches.length];
			if (!branch) throw new Error('Missing demo branch.');
			const first = Math.floor((cycle * days) / 4);
			const last = Math.floor(((cycle + 1) * days) / 4) - 1;
			const recentReceipt = cycle === 3 && index % 25 === 24;
			const receiptDay = recentReceipt
				? last - (index % 3)
				: first + ((index * 37 + cycle * 13) % (last - first - 7));
			const issueDay = recentReceipt ? receiptDay : receiptDay + 2 + (index % 3);
			const receiptUnits = (12 + (index % 13)) * 1000 + (family.unit === 'kg' ? 500 : 0);
			const sellThrough = index % 5 === 0;
			const issueUnits = sellThrough && cycle !== 3 ? receiptUnits : (4 + (index % 5)) * 1000;
			const shelfLife = index % 25 === 0 ? 14 : family.shelfLife;
			const expiresOn =
				shelfLife === null
					? null
					: dayString(startDay + (receiptDay + shelfLife) * millisecondsPerDay);
			movements.push({
				operationId: operationId(`${through}:${sku}:${String(cycle)}:receipt`),
				sku,
				kind: 'receipt',
				branch,
				occurredAt: kigaliTimestamp(receiptDay, index % 10 === 0 ? 0 : 9),
				reason: 'Synthetic inventory demo receipt',
				units: receiptUnits,
				expiresOn,
			});
			movements.push({
				operationId: operationId(`${through}:${sku}:${String(cycle)}:issue`),
				sku,
				kind: 'issue',
				branch,
				occurredAt: kigaliTimestamp(issueDay, index % 10 === 0 ? 23 : 15),
				reason: 'Synthetic inventory demo issue',
				units: issueUnits,
				expiresOn: null,
			});
			if (cycle === 3) {
				movements.push({
					operationId: operationId(`${through}:${sku}:final:issue`),
					sku,
					kind: 'issue',
					branch,
					occurredAt: kigaliTimestamp(Math.min(last, receiptDay + 7), 18),
					reason: 'Synthetic inventory demo replenishment cycle issue',
					units: sellThrough ? receiptUnits - issueUnits : 2000,
					expiresOn: null,
				});
			}
		}
	}

	movements.sort((a, b) => {
		const timeOrder = a.occurredAt.localeCompare(b.occurredAt);
		return timeOrder || a.operationId.localeCompare(b.operationId);
	});
	/** @type {Map<string, Balance>} */
	const balances = new Map();
	/** @type {Record<string, MovementCounts>} */
	const byMonth = {};
	/** @type {Record<string, MovementCounts>} */
	const byBranch = {};
	const totals = { receipts: 0, issues: 0 };
	for (const movement of movements) {
		const key = `${movement.sku}:${movement.branch}`;
		/** @type {Balance} */
		const balance = balances.get(key) ?? {
			sku: movement.sku,
			branch: movement.branch,
			onHand: 0,
			lots: new Map(),
		};
		applyMovement(balance, movement);
		balances.set(key, balance);
		const month = kigaliDay(movement.occurredAt).slice(0, 7);
		countMovement((byMonth[month] ??= { receipts: 0, issues: 0 }), movement);
		countMovement((byBranch[movement.branch] ??= { receipts: 0, issues: 0 }), movement);
		countMovement(totals, movement);
	}

	return {
		summary: {
			dataset: `${namespace}:${through}`,
			start,
			through,
			timeZone: 'Africa/Kigali',
			products: products.length,
			...totals,
			totalRecords: products.length + movements.length,
			expectedBalanceRows: balances.size,
			byMonth,
			byBranch,
		},
		products,
		movements: movements.map(({ units, ...movement }) => ({
			...movement,
			quantity: decimalQuantity(units),
		})),
		balances: [...balances.values()].map(({ sku, branch, onHand, lots }) => ({
			sku,
			branch,
			onHand: decimalQuantity(onHand),
			lots: [...lots.entries()]
				.filter(([, units]) => units > 0)
				.map(([expiresOn, units]) => ({ expiresOn, quantity: decimalQuantity(units) })),
		})),
	};
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
	try {
		const { values } = parseArgs({
			options: { through: { type: 'string' }, json: { type: 'boolean' } },
		});
		if (!values.through) throw new Error('Provide --through YYYY-MM-DD.');
		const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Kigali' }).format(
			new Date(),
		);
		if (values.through > today) throw new Error('The end date cannot be in the future in Kigali.');
		const dataset = generateInventoryDemo(values.through);
		process.stdout.write(`${JSON.stringify(values.json ? dataset : dataset.summary, null, 2)}\n`);
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Inventory generation failed.';
		process.stderr.write(`${message}\n`);
		process.exitCode = 1;
	}
}
