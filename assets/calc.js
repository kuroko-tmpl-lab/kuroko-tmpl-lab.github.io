/* 計算ロジック（外部ライブラリなし）。ブラウザでは window.Calc、Node では module.exports。 */
(function (root) {
  'use strict';
  var Calc = {};

  /** 報酬に対する源泉徴収税額（復興特別所得税込み）。base=源泉徴収の対象となる支払金額（円） */
  Calc.gensen = function (base) {
    base = Math.floor(base);
    if (!(base > 0)) return 0;
    if (base <= 1000000) return Math.floor(base * 0.1021);
    return Math.floor((base - 1000000) * 0.2042 + 102100);
  };

  /**
   * 報酬の源泉徴収。mode:
   *  'excl'  : 入力額は税抜（消費税は別に請求・区分記載）
   *  'incl'  : 入力額は税込で、請求書で消費税額が区分されている → 税抜額に対して源泉
   *  'nosplit': 入力額は税込で、消費税が区分されていない → 税込額全体に対して源泉
   */
  Calc.gensenInvoice = function (amount, mode, rate) {
    rate = rate == null ? 0.10 : rate;
    amount = Math.floor(amount);
    var base, tax, total;
    if (mode === 'excl') {
      base = amount; tax = Math.floor(amount * rate); total = base + tax;
    } else if (mode === 'incl') {
      total = amount; base = Math.ceil(amount / (1 + rate) - 1e-9);
      // 税込→税抜は切り上げ気味に丸めて「税抜+消費税=税込」を保つ
      tax = total - base;
    } else {
      total = amount; base = amount; tax = 0;
    }
    var w = Calc.gensen(base);
    return { base: base, tax: tax, total: total, withheld: w, pay: total - w };
  };

  /** 手取り額（振込額）から、支払金額（税込・消費税区分なし）を逆算。見つからなければ最も近い額 */
  Calc.grossFromNet = function (net) {
    net = Math.floor(net);
    if (!(net > 0)) return null;
    var est = net <= 897900 ? net / 0.8979 : (net - 102100) / 0.7958;
    var start = Math.floor(est) - 3, best = null;
    for (var g = start; g <= start + 8; g++) {
      var diff = Math.abs(g - Calc.gensen(g) - net);
      if (best === null || diff < best.diff) best = { gross: g, diff: diff };
      if (diff === 0) break;
    }
    var g2 = best.gross;
    return { gross: g2, withheld: Calc.gensen(g2), net: g2 - Calc.gensen(g2), exact: best.diff === 0 };
  };

  function rnd(v, how) {
    if (how === 'ceil') return Math.ceil(v - 1e-9);
    if (how === 'round') return Math.round(v + 1e-9);
    return Math.floor(v + 1e-9);
  }

  /** 税込↔税抜。dir: 'toIncl' | 'toExcl' */
  Calc.consumption = function (amount, rate, dir, how) {
    var excl, incl, tax;
    if (dir === 'toIncl') {
      excl = amount; tax = rnd(amount * rate, how); incl = excl + tax;
    } else {
      incl = amount; excl = rnd(amount / (1 + rate), how); tax = incl - excl;
    }
    return { excl: excl, tax: tax, incl: incl };
  };

  /** 経費按分。total=按分前の総額、ratio=事業割合(0-100) */
  Calc.anbun = function (total, ratio) {
    ratio = Math.max(0, Math.min(100, ratio));
    var biz = Math.floor(total * ratio / 100);
    return { biz: biz, personal: total - biz, ratio: ratio };
  };

  /** 青色申告特別控除の目安。年分: 2026(令和8年分) or 2027(令和9年分以降) */
  Calc.aoiro = function (o) {
    // o: {year, aoiro(承認済み), fukushiki(複式簿記), etax, yuryo(優良な電子帳簿保存 or 請求書データ連携), ontime(期限内), genkin(現金主義), jigyo(事業的規模), over1000(前々年収入1000万円超)}
    var note = [];
    if (!o.aoiro) return { amount: 0, note: ['青色申告承認申請書の提出（承認）が前提です。白色申告では青色申告特別控除は使えません。'] };
    if (o.genkin) return { amount: 10, note: ['現金主義の特例を受けている場合、控除は10万円です。'] };
    if (!o.jigyo) return { amount: 10, note: ['不動産所得で事業的規模でない場合などは、控除は10万円までです。'] };
    if (!o.ontime) note.push('期限後の申告は、控除が10万円になります。');
    var amt;
    if (!o.ontime) amt = 10;
    else if (!o.fukushiki) {
      amt = (o.year >= 2027 && o.over1000) ? 0 : 10;
      if (o.year >= 2027 && o.over1000) note.push('令和9年分以降、簡易簿記で前々年の事業収入が1,000万円を超えると控除なしになる見込みです。');
    } else if (o.year >= 2027) {
      if (o.etax && o.yuryo) amt = 75;
      else if (o.etax) amt = 65;
      else amt = 10;
    } else {
      if (o.etax || o.yuryo) amt = 65;
      else amt = 55;
    }
    if (o.fukushiki && o.ontime) {
      if (o.year >= 2027) {
        if (amt === 65) note.push('「優良な電子帳簿保存」または請求書データ等との自動連携を満たせば75万円になる可能性があります。');
        if (amt === 10) note.push('書面提出の場合は10万円になる見込みです。e-Taxで電子申告すると65万円以上を狙えます。');
      } else if (amt === 55) note.push('e-Taxで電子申告するか、電子帳簿保存の要件を満たすと65万円になります。');
    }
    return { amount: amt, note: note };
  };

  /** 副業の所得 */
  Calc.fukugyo = function (income, expense) {
    var profit = Math.floor(income) - Math.floor(expense);
    return { profit: profit, over20: profit > 200000 };
  };

  /** 領収書（売上代金に係る金銭の受取書）の印紙税額。amount=受取金額（税込/税抜は区分記載なら区分後の額を渡す） */
  Calc.inshi = function (amount) {
    amount = Math.floor(amount);
    if (!(amount >= 0)) return null;
    if (amount < 50000) return 0;
    var t = [[1000000, 200], [2000000, 400], [3000000, 600], [5000000, 1000], [10000000, 2000], [20000000, 4000],
             [30000000, 6000], [50000000, 10000], [100000000, 20000], [200000000, 40000], [300000000, 60000],
             [500000000, 100000], [1000000000, 150000]];
    for (var i = 0; i < t.length; i++) if (amount <= t[i][0]) return t[i][1];
    return 200000;
  };

  /** 定額法の償却率（耐用年数省令別表八: 1/耐用年数を小数第4位で切り上げ） */
  Calc.teigakuRate = function (life) { return Math.ceil(1000 / life - 1e-9) / 1000; };

  /** 定額法の減価償却スケジュール。cost=取得価額, life=耐用年数, months=初年度に事業で使った月数(1-12), ratio=事業専用割合(0-100) */
  Calc.depreciation = function (cost, life, months, ratio) {
    cost = Math.floor(cost); life = Math.floor(life); months = Math.max(1, Math.min(12, Math.floor(months)));
    ratio = ratio == null ? 100 : Math.max(0, Math.min(100, ratio));
    var rate = Calc.teigakuRate(life), annual = Math.floor(cost * rate), rows = [], book = cost, y = 1;
    while (book > 1 && y < 200) {
      var d = (y === 1) ? Math.floor(cost * rate * months / 12) : annual;
      d = Math.min(d, book - 1);
      book -= d;
      rows.push({ year: y, dep: d, book: book, expense: Math.floor(d * ratio / 100) });
      y++;
    }
    return { rate: rate, rows: rows };
  };

  /** 手数料差引後の受取額。rate(0-1)、fixed=1件ごとの固定手数料 */
  Calc.fee = function (price, rate, fixed) {
    var fee = Math.floor(price * rate) + fixed;
    return { fee: fee, net: price - fee };
  };
  /** 受取額から必要な販売価格を逆算（最小の整数価格） */
  Calc.priceForNet = function (net, rate, fixed) {
    var p = Math.max(1, Math.floor((net + fixed) / (1 - rate)) - 2);
    for (var i = 0; i < 10; i++, p++) if (Calc.fee(p, rate, fixed).net >= net) return p;
    return p;
  };

  /** 日割り: 月額 ÷ 基準日数 × 利用日数 */
  Calc.hiwari = function (monthly, baseDays, useDays) {
    return Math.floor(monthly * useDays / baseDays);
  };

  /** 利益・利益率 */
  Calc.margin = function (cost, price) {
    var profit = price - cost;
    return { profit: profit, marginRate: price > 0 ? profit / price * 100 : 0, markup: cost > 0 ? profit / cost * 100 : 0, costRate: price > 0 ? cost / price * 100 : 0 };
  };
  /** 原価と目標利益率(売価に対する%)から売価 */
  Calc.priceForMargin = function (cost, marginPct) {
    return marginPct >= 100 ? null : Math.ceil(cost / (1 - marginPct / 100) - 1e-9);
  };

  /** 実質時給 */
  Calc.jikyu = function (reward, hours, expense, feeRate) {
    var fee = Math.floor(reward * feeRate), net = reward - fee - expense;
    return { fee: fee, net: net, hourly: hours > 0 ? Math.floor(net / hours) : null };
  };

  /** 目標利益に必要な販売数。price=単価, unitCost=1個の原価, rate=手数料率(0-1), fixedFee=1個の固定手数料, fixedCost=期間の固定費 */
  Calc.units = function (target, price, unitCost, rate, fixedFee, fixedCost) {
    var per = price - unitCost - Math.floor(price * rate) - fixedFee;
    if (per <= 0) return { per: per, units: null };
    return { per: per, units: Math.ceil((target + fixedCost) / per) };
  };

  Calc.yen = function (n) {
    return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '円';
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Calc;
  else root.Calc = Calc;
})(typeof window !== 'undefined' ? window : this);
