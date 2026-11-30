// 일괄 올리기 전에 '앱에 이미 있는 것' 을 걸러낸다.
//
// 학교는 이렇게 일한다. 앱에서 월간 계획을 내보내 선생님들께 돌리고, 엑셀로 수합된
// 것을 합쳐 다시 앱에 올린다. 그러면 처음부터 앱에 있던 활동이 한 번 더 들어간다.
// 같은 활동이 두 개씩 달력에 서고, 주간 서식에도 두 줄씩 찍힌다.
//
// 같은 날, 같은 활동명이면 같은 활동으로 본다. 다만 학년이나 시간이 서로 어긋나면
// 다른 활동이다 — '예방교육(3-4학년)' 과 '예방교육(5-6학년)' 을 한 날에 따로 할 수 있다.
// 장소·시간이 조금 달라도 같은 활동이면 '이미 있음' 으로 두고, 무엇이 다른지 적어 준다.
// 엑셀에서 누가 장소를 고쳐 보냈을 수 있어서다.
import { list } from './store.js';
import { occursOn } from './model.js';
import { gradeSet, timeRange, overlapsTime } from './conflict.js';
import { normGrades, normTime } from './lib/notation.js';

/**
 * 활동명의 줄기 — 괄호와 띄어쓰기·문장부호를 걷어 낸 것.
 * 월간 서식은 '활동명(대상, 시간, 장소)' 로 내보내고, 엑셀을 거쳐 돌아오면 괄호 안이
 * 칸으로 갈라지기도 하고 붙어 있기도 하다. 괄호 밖만 보면 어느 쪽이든 같다.
 */
export function titleCore(t) {
  let s = normTime(normGrades(String(t || '')));
  for (let i = 0; i < 3; i++) s = s.replace(/\([^()]*\)|（[^（）]*）/g, '');
  return s.replace(/[^가-힣A-Za-z0-9]+/g, '');
}

/** 학년·시간이 서로 어긋나는가 (둘 다 적혀 있을 때만 따진다) */
function differs(a, b) {
  const ga = gradeSet([a.target, a.title].filter(Boolean).join(' '));
  const gb = gradeSet([b.target, b.title].filter(Boolean).join(' '));
  if (ga && gb && ![...ga].some((g) => gb.has(g))) return true;
  const ta = timeRange(a.time);
  const tb = timeRange(b.time);
  if (ta && tb && !overlapsTime(ta, tb)) return true;
  return false;
}

/** 같은 활동인데 칸 값이 다른 것 — '장소 다름' 처럼 알려 준다 */
function diffsOf(row, a) {
  const flat = (x) => normTime(normGrades(String(x || ''))).replace(/\s+/g, '');
  const out = [];
  for (const [k, label] of [['time', '시간'], ['target', '대상'], ['place', '장소']]) {
    if (row[k] && a[k] && flat(row[k]) !== flat(a[k])) out.push(`${label} 다름(앱: ${a[k]})`);
  }
  return out;
}

/**
 * 쉼표로 갈라진 활동명을 다시 잇는다.
 *
 * 월간 서식은 한 칸에 여러 활동을 쉼표로 이어 적는다. 그래서 불러올 때 쉼표에서 끊는데,
 * 활동명 안에도 쉼표가 있으면('장애이해, 인권, 학교폭력 예방교육') 한 활동이 세 건이
 * 됐다. 이어 붙인 이름이 앱이 아는 활동명(이미 있는 일정·배운 사례)과 같을 때만 잇는다.
 * 앞 조각들에 시간·대상·장소가 붙어 있으면 따로 선 활동이라 잇지 않는다.
 *
 * @returns {{ rows, merged }}  merged = 이어 붙인 건수
 */
export function rejoinSplitTitles(rows) {
  const known = new Set([
    ...list('activities').map((a) => titleCore(a.title)),
    ...list('lessons').map((l) => titleCore(l.title)),
  ].filter((k) => k.length >= 2));
  const out = [];
  let merged = 0;
  for (let i = 0; i < rows.length; i++) {
    let took = 0;
    for (let n = Math.min(5, rows.length - i); n >= 2; n--) {
      const seg = rows.slice(i, i + n);
      if (!seg.every((r) => r.date === seg[0].date && r.title)) continue;
      if (!seg.slice(0, -1).every((r) => !r.time && !r.target && !r.place && !r.endDate)) continue;
      const title = seg.map((r) => String(r.title).trim()).join(', ');
      if (!known.has(titleCore(title))) continue;
      const last = seg[seg.length - 1];
      out.push({ ...last, title, _raw: seg.map((r) => r._raw || '').filter(Boolean).join(' / ') || last._raw });
      took = n;
      merged += 1;
      break;
    }
    if (took) i += took - 1;
    else out.push(rows[i]);
  }
  return { rows: out, merged };
}

/**
 * 올리려는 줄마다 '이미 있는 것' 을 찾아 표시한다. 찾으면 체크를 끈다.
 * 앱에 있는 것(반려된 것은 빼고)과, 같은 묶음 안에서 앞서 나온 줄을 함께 본다 —
 * 여러 선생님 시트를 합치면 같은 줄이 두 번 들어 있기도 하다.
 *
 * @returns {{ inApp, inBatch }} 앱에 이미 있어 끈 건수 / 묶음 안에서 겹쳐 끈 건수
 */
export function markDuplicates(rows) {
  const pool = list('activities').filter((a) => a.status !== 'rejected' && a.title);
  const seen = [];
  let inApp = 0;
  let inBatch = 0;
  for (const r of rows) {
    delete r._dup;
    if (!r.title || !r.date) continue;
    const core = titleCore(r.title);
    if (core.length < 2) continue;
    const hit = pool.find((a) => occursOn(a, r.date) && titleCore(a.title) === core && !differs(r, a));
    if (hit) {
      r._dup = { where: 'app', of: hit, diffs: diffsOf(r, hit) };
      r._include = false;
      inApp += 1;
    } else {
      const twin = seen.find((x) => x.date === r.date && titleCore(x.title) === core && !differs(r, x));
      if (twin) {
        r._dup = { where: 'batch', of: twin, diffs: diffsOf(r, twin) };
        r._include = false;
        inBatch += 1;
      }
    }
    seen.push(r);
  }
  return { inApp, inBatch };
}

/** 칸에 띄울 한 줄 설명 */
export function dupLabel(d) {
  const when = d.of.date ? `${Number(d.of.date.slice(5, 7))}.${Number(d.of.date.slice(8, 10))}.` : '';
  const what = [d.of.time, d.of.title, d.of.target, d.of.place].filter(Boolean).join(' · ');
  return d.where === 'app'
    ? `앱에 이미 있습니다: ${when} ${what}`
    : `위 줄과 같습니다: ${when} ${what}`;
}
