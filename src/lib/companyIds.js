// 거래처 번호(id)를 바뀌지 않게 지킨다.
//
// 저장된 명세서는 공급받는자를 거래처 id로 기억한다(receiverId). 예전에는 업체목록.xls에서 읽은 거래처의 id가
// '엑셀의 몇 번째 줄'(xls-row-N)이라, 엑셀에 거래처를 넣거나 빼고 다시 읽으면 같은 id에 다른 회사가 들어와서
// 옛 명세서가 엉뚱한 회사로 찍혔다. 이제는
//   · 거래처마다 한 번 정한 id를 계속 쓴다(newCompanyId).
//   · 엑셀을 다시 읽을 때는 사업자번호, 없으면 상호로 지금 목록의 거래처와 맞춰 그 id를 이어 쓴다(reconcileCompanies).
//     엑셀에 없는 거래처는 지우지 않고 남긴다(덮어쓰기가 아니라 합치기).
//   · 예전 줄 번호 id와 그것을 가리키던 명세서는 앱을 열 때 한 번 바로잡는다(repairCompanyLinks).
import { normalizeCompanyName, nameSimilarity, matchReceiver, AUTO_MATCH_SCORE } from './companyLookup';

export const newCompanyId = () => `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
export const isPositionalId = (id) => /^xls-row-\d+$/.test(String(id || ''));

const FIELDS = ['name', 'president', 'regNo', 'businessType', 'businessItem', 'address', 'phone'];
const regDigits = (c) => String(c?.regNo || '').replace(/\D/g, '');
const nameKey = (c) => normalizeCompanyName(c?.name || '');

// 엑셀에서 읽은 목록(parsed)을 지금 목록(existing)에 합친다.
// 반환: { list, added, updated, unchanged, keptOnlyInApp }
export function reconcileCompanies(existing, parsed) {
  const used = new Set();
  const byReg = new Map();
  const byName = new Map();
  existing.forEach((c) => {
    const r = regDigits(c);
    if (r.length >= 10 && !byReg.has(r)) byReg.set(r, c);
    const n = nameKey(c);
    if (n && !byName.has(n)) byName.set(n, c);
  });
  let added = 0, updated = 0, unchanged = 0;
  const fromFile = parsed.map((p) => {
    const r = regDigits(p);
    let match = r.length >= 10 ? byReg.get(r) : null;
    if (!match || used.has(match.id)) match = byName.get(nameKey(p));
    if (match && !used.has(match.id)) {
      used.add(match.id);
      const merged = { ...match };
      FIELDS.forEach((f) => { merged[f] = p[f] ?? ''; });
      if (FIELDS.some((f) => String(match[f] ?? '') !== String(merged[f] ?? ''))) updated += 1; else unchanged += 1;
      return merged;
    }
    added += 1;
    return { ...p, id: newCompanyId(), createdAt: Date.now() };
  });
  const keep = existing.filter((c) => !used.has(c.id));
  return { list: [...fromFile, ...keep], added, updated, unchanged, keptOnlyInApp: keep.length };
}

// 앱을 열 때 한 번: 줄 번호 id(xls-row-N)를 고정 id로 바꾸고, 그 id를 가리키던 명세서·별칭·명세서별 수정값을 옮긴다.
// 명세서가 가리키던 회사가 그 명세서의 엑셀 이름과 전혀 다르면(줄이 밀려 다른 회사를 가리키게 된 것) 이름으로
// 확실히 찾히는 회사로 바로잡는다. 바꿀 것이 없으면 null.
export function repairCompanyLinks({ companies, transactions, receiverAliases }) {
  const needsIds = companies.some((c) => isPositionalId(c.id));
  const danglingTx = transactions.some((t) => isPositionalId(t.receiverId));
  if (!needsIds && !danglingTx) return null;

  const idMap = new Map();
  const nextCompanies = companies.map((c) => {
    if (!isPositionalId(c.id)) return c;
    const id = newCompanyId();
    idMap.set(c.id, id);
    return { ...c, id };
  });
  const mapId = (id) => idMap.get(id) || id;
  const aliases = Object.fromEntries(Object.entries(receiverAliases || {}).map(([k, v]) => [k, mapId(v)]));

  let relinked = 0, corrected = 0;
  const nextTransactions = transactions.map((t) => {
    if (!isPositionalId(t.receiverId) && !t.receiverOverride) return t;
    let receiverId = t.receiverId;
    let changed = false;
    if (isPositionalId(t.receiverId)) {
      const target = nextCompanies.find((c) => c.id === mapId(t.receiverId));
      const auto = matchReceiver(nextCompanies, t.companyName, aliases);
      const fits = target && (auto.company?.id === target.id || nameSimilarity(target.name, t.companyName) >= AUTO_MATCH_SCORE);
      if (fits) receiverId = target.id;
      else if (auto.company && !auto.ambiguous) { receiverId = auto.company.id; corrected += 1; }
      else receiverId = target ? target.id : t.receiverId;
      changed = receiverId !== t.receiverId;
      if (changed) relinked += 1;
    }
    let receiverOverride = t.receiverOverride;
    if (receiverOverride && Object.keys(receiverOverride).some((k) => idMap.has(k))) {
      receiverOverride = Object.fromEntries(Object.entries(receiverOverride).map(([k, v]) => [mapId(k), v]));
      changed = true;
    }
    if (!changed) return t;
    const fixed = { ...t, receiverId, receiverOverride };
    if (receiverId !== mapId(t.receiverId)) fixed.receiverRepairedFrom = t.receiverId;
    return fixed;
  });
  return { companies: nextCompanies, transactions: nextTransactions, receiverAliases: aliases, relinked, corrected, idMap };
}
