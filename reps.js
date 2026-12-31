// Comptage de répétitions et coach de mouvement à partir des repères MediaPipe (x, y normalisés, y vers le bas).
(function (G) {
  const I = { ls: 11, rs: 12, le: 13, re: 14, lw: 15, rw: 16, lh: 23, rh: 24, lk: 25, rk: 26, la: 27, ra: 28 };
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const ok = (p, v = 0.4) => p && (p.visibility ?? 1) >= v;
  const avg = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  const angle = (a, b, c, asp) => {
    const v1 = [(a.x - b.x) * asp, a.y - b.y], v2 = [(c.x - b.x) * asp, c.y - b.y];
    const d = Math.hypot(...v1) * Math.hypot(...v2);
    return d ? Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / d))) * 180 / Math.PI : 180;
  };
  const tilt = (top, bottom, asp) => Math.abs(Math.atan2((top.x - bottom.x) * asp, bottom.y - top.y)) * 180 / Math.PI;

  // Lit une pose : null si le corps n'est pas assez visible. Hauteurs en longueurs de tronc.
  function read(lm, asp) {
    const g = k => lm[I[k]];
    if (![g("ls"), g("rs"), g("lh"), g("rh")].every(p => ok(p))) return null;
    const sh = mid(g("ls"), g("rs")), hip = mid(g("lh"), g("rh"));
    const torso = Math.hypot((sh.x - hip.x) * asp, sh.y - hip.y);
    if (torso < 0.06) return null;
    const hOf = (w, s) => (s.y - w.y) / torso, hh = w => (hip.y - w.y) / torso;
    const out = { sh, hip, torso, lean: tilt(sh, hip, asp), shAsym: Math.abs(g("ls").y - g("rs").y) / torso };
    out.hL = ok(g("lw")) ? hOf(g("lw"), g("ls")) : -9; out.hR = ok(g("rw")) ? hOf(g("rw"), g("rs")) : -9;
    out.eL = ok(g("le")) && ok(g("lw")) ? angle(g("ls"), g("le"), g("lw"), asp) : 0;
    out.eR = ok(g("re")) && ok(g("rw")) ? angle(g("rs"), g("re"), g("rw"), asp) : 0;
    out.wm = ok(g("lw")) && ok(g("rw")) ? hh(mid(g("lw"), g("rw"))) : ok(g("lw")) ? hh(g("lw")) : ok(g("rw")) ? hh(g("rw")) : -9;
    const kn = ok(g("lk")) && ok(g("rk")) ? mid(g("lk"), g("rk")) : null;
    out.hipAng = kn ? angle(sh, hip, kn, asp) : 180;
    out.kneeDrop = kn ? (kn.y - hip.y) / torso : 9; // 0 = hanches au niveau des genoux
    return out;
  }

  // Compteur à deux seuils (hystérésis) : « haut » puis retour « bas » = 1 répétition.
  function makeSig(cfg) {
    let state = "down", ema = null, cur = null, lastEnd = -9, t0 = null, minDrop = 9;
    const reps = [];
    return {
      reps,
      get value() { return ema; },
      update(t, p) {
        if (!p) return null;
        const raw = cfg.sig(p);
        if (raw < -5) return null;
        ema = ema == null ? raw : ema * 0.5 + raw * 0.5;
        minDrop = Math.min(minDrop, p.kneeDrop);
        if (state === "down" && ema > cfg.up && t - lastEnd > 0.35) {
          state = "up";
          cur = { start: t0 ?? t, peak: ema, peakT: t, lean: p.lean, hipAng: p.hipAng, elbow: 0, asym: p.shAsym, arm: cfg.arm(p), drop: minDrop };
        }
        if (state === "up") {
          if (ema >= cur.peak) {
            cur.peak = ema; cur.peakT = t; cur.hipAng = p.hipAng;
            cur.elbow = cur.arm === "L" ? p.eL : cur.arm === "R" ? p.eR : Math.min(p.eL || 180, p.eR || 180);
          }
          cur.lean = Math.max(cur.lean, p.lean); cur.asym = Math.max(cur.asym, p.shAsym);
          if (ema < cfg.down) {
            state = "down"; cur.end = t; cur.dur = t - cur.start; lastEnd = t; t0 = t; cur.drop = minDrop; minDrop = 9;
            cur.dbg = `pic ${cur.peak.toFixed(2)} · coude ${Math.round(cur.elbow)}° · tronc ${Math.round(cur.lean)}° · ${cur.dur.toFixed(1)} s`;
            reps.push(cur); const r = cur; cur = null; return r;
          }
        }
        return null;
      },
    };
  }
  const best = p => Math.max(p.hL, p.hR);
  const CFG = {
    press: { up: 0.6, down: 0.35, sig: best, arm: p => (p.hL >= p.hR ? "L" : "R") },
    swing: { up: 0.55, down: 0.15, sig: p => p.wm, arm: () => "LR" },
    clean: { up: -0.35, down: -0.8, sig: best, arm: p => (p.hL >= p.hR ? "L" : "R") },
    snatch: { up: 0.6, down: -0.3, sig: best, arm: p => (p.hL >= p.hR ? "L" : "R") },
  };
  const makeCounter = mode => makeSig(CFG[mode] || CFG.press);
  const makeTech = kind => makeSig(CFG[kind] || CFG.press);

  // Complexe ABC : 2 cleans, 1 press, 3 front squats (à une kettlebell : 2 press, 4 squats).
  // Un tour est rendu après le dernier squat ; les squats ne comptent qu'après le press.
  function makeComplex(kb) {
    const P = kb === 1 ? 2 : 1, S = kb === 1 ? 4 : 3, prog = { press: 0, squat: 0, P, S };
    let ema = null, up = false, low = false, t0 = null, peak = 0, lean = 0, elbow = 0, asym = 0, drop = 9, tStart = null;
    return {
      prog,
      get value() { return ema; },
      update(t, p) {
        if (!p) return null;
        const raw = kb === 1 ? best(p) : Math.min(p.hL, p.hR);
        if (raw < -5) return null;
        ema = ema == null ? raw : ema * 0.5 + raw * 0.5;
        if (tStart == null) tStart = t;
        lean = Math.max(lean, p.lean); asym = Math.max(asym, p.shAsym);
        if (prog.press < P) {
          if (!up && ema > 0.6) { up = true; peak = Math.max(peak, ema); elbow = kb === 1 ? Math.max(p.eL, p.eR) : Math.min(p.eL || 180, p.eR || 180); }
          if (up) { if (ema > peak) { peak = ema; elbow = kb === 1 ? Math.max(p.eL, p.eR) : Math.min(p.eL || 180, p.eR || 180); } if (ema < 0.35) { up = false; prog.press++; } }
          return null;
        }
        if (prog.squat < S) {
          drop = Math.min(drop, p.kneeDrop);
          if (!low && p.kneeDrop < 0.7) low = true;
          if (low && p.kneeDrop > 0.95) { low = false; prog.squat++; }
        }
        if (prog.squat >= S) {
          const r = { peak, lean, elbow, asym, drop, hipAng: 180, dur: t - tStart, arm: "LR" };
          r.dbg = `press ${peak.toFixed(2)} · coude ${Math.round(elbow)}° · squat ${drop.toFixed(2)} · tronc ${Math.round(lean)}°`;
          prog.press = 0; prog.squat = 0; up = low = false; peak = 0; lean = 0; elbow = 0; asym = 0; drop = 9; tStart = null;
          return r;
        }
        return null;
      },
    };
  }

  // Défauts d'une répétition, selon l'exercice (fm : press, abc, tclean, tpress, tswing, tsnatch).
  function flaws(fm, r) {
    const f = [];
    if (fm === "press" || fm === "tpress") {
      if (r.peak < 1.0 || (r.elbow && r.elbow < 160)) f.push("lockout");
      if (r.lean > 14) f.push("cambre");
    } else if (fm === "abc") {
      if (r.peak < 1.0 || (r.elbow && r.elbow < 160)) f.push("lockout");
      if (r.lean > 14) f.push("cambre");
      if (r.drop > 0.35) f.push("squat");
    } else if (fm === "tswing") {
      if (r.peak > 1.2) f.push("bras");
      if (r.hipAng < 160) f.push("hanches");
      if (r.lean > 12) f.push("cambre");
    } else if (fm === "tclean") {
      if (r.peak < -0.45) f.push("rack");
      if (r.lean > 20) f.push("loin");
    } else if (fm === "tsnatch") {
      if (r.peak < 1.0 || (r.elbow && r.elbow < 160)) f.push("lockout");
      if (r.lean > 16) f.push("loin");
    }
    return f;
  }
  const COACH = {
    lockout: { say: "Verrouille le bras", short: "lockout incomplet", why: "Un bras tendu au-dessus de l'épaule porte la charge sur les os, pas sur l'épaule.", how: ["Pousse jusqu'à ce que le coude soit tendu et le poignet au-dessus de l'épaule.", "Pause d'une demi-seconde en haut, biceps près de l'oreille."] },
    cambre: { say: "Garde le tronc gainé", short: "dos cambré", why: "Se pencher en arrière pour finir la rep donne du jeu au bas du dos.", how: ["Serre les fessiers et les abdos avant de pousser.", "Garde les côtes vers le bas, regard droit devant."] },
    squat: { say: "Descends plus bas", short: "squat trop haut", why: "Un squat plus profond travaille mieux les jambes et garde le torse vertical avec la charge au rack.", how: ["Descends jusqu'à ce que les hanches arrivent au niveau des genoux.", "Garde les coudes serrés et la charge contre la poitrine."] },
    bras: { say: "Ne tire pas avec les bras", short: "bras trop hauts", why: "Dans le swing, la kettlebell monte par la poussée des hanches, pas par les bras.", how: ["Laisse la kettlebell monter jusqu'à hauteur de poitrine.", "Les bras restent détendus, la poussée vient des hanches."] },
    hanches: { say: "Verrouille les hanches", short: "hanches non verrouillées", why: "Finir debout, fessiers serrés, donne la puissance du swing et protège le dos.", how: ["Termine chaque swing droit comme un piquet.", "Serre les fessiers en haut, sans te pencher en arrière."] },
    rack: { say: "Monte au rack", short: "rack incomplet", why: "La kettlebell doit se poser contre la poitrine pour que la suite du mouvement soit stable.", how: ["Ramène le coude contre le corps et pose la cloche sur l'avant-bras.", "Poignet droit, cloche au niveau de la poitrine."] },
    loin: { say: "Protège ton dos", short: "dos penché", why: "Un tronc trop incliné à la fin du mouvement charge le bas du dos.", how: ["Finis grand, hanches sous les épaules.", "Évite de te pencher en arrière pour récupérer la cloche."] },
    devant: { say: "Garde la cloche proche", short: "cloche trop devant", why: "Une cloche loin du corps tire sur les épaules et le dos.", how: ["Fais passer la cloche près du corps.", "Pousse les hanches avant de tirer."] },
    poignet: { say: "Poignet droit", short: "poignet plié", why: "Un poignet plié rend la cloche instable.", how: ["Aligne la cloche sur l'avant-bras.", "Serre la poignée avant de monter."] },
    talons: { say: "Garde les talons au sol", short: "talons décollés", why: "Les talons au sol gardent l'équilibre et la poussée des jambes.", how: ["Répartis le poids sur tout le pied.", "Pousse dans le sol avant de monter."] },
    jambes: { say: "Utilise les jambes", short: "jambes inactives", why: "Les jambes donnent l'élan de départ et soulagent les épaules.", how: ["Fléchis légèrement les genoux avant de pousser.", "Étends les jambes en même temps que les bras."] },
    fatigue: { say: "Garde le tempo", short: "ralentissement", why: "Tu ralentis en fin de série : la technique s'effrite quand la fatigue arrive.", how: ["Prends une charge ou un volume qui te laisse garder le même rythme.", "Arrête la série dès que le tempo chute."] },
    asym: { say: "Épaules à plat", short: "épaules inclinées", why: "Des épaules inégales déséquilibrent le mouvement.", how: ["Garde les deux épaules à la même hauteur.", "Rentre le menton et allonge la nuque."] },
  };
  const ORDER = ["lockout", "cambre", "loin", "squat", "bras", "hanches", "rack", "devant", "poignet", "talons", "jambes", "fatigue", "asym"];
  const cue = f => { const a = Array.isArray(f) ? f : f ? [f] : []; return ORDER.find(k => a.includes(k)) || null; };
  function summarize(fm, reps) {
    const n = reps.length, res = { n, notes: [], tip: null, top: null, clean: 0, durs: reps.map(r => +(r.dur || 0).toFixed(2)) };
    if (!n) return res;
    const cnt = {};
    reps.forEach(r => { r.flaws = flaws(fm, r); r.flaws.forEach(k => (cnt[k] = (cnt[k] || 0) + 1)); });
    const th = Math.max(1, Math.floor(n / 3)), a = avg(res.durs.slice(0, th)), b = avg(res.durs.slice(-th));
    if (n >= 6 && b > a * 1.25) cnt.fatigue = n;
    if (n >= 3 && avg(reps.map(r => r.asym || 0)) > 0.12) cnt.asym = n;
    const ranked = Object.entries(cnt).sort((x, y) => y[1] - x[1]);
    ranked.forEach(([k, c]) => res.notes.push(`${COACH[k].short} : ${Math.min(c, n)}/${n}`));
    if (ranked.length) { res.top = ranked[0][0]; res.tip = COACH[res.top].how[0]; }
    res.tempo = +avg(res.durs).toFixed(2);
    res.peak = +avg(reps.map(r => r.peak)).toFixed(2);
    res.clean = reps.filter(r => !r.flaws.length).length;
    return res;
  }
  G.Reps = { read, makeCounter, makeTech, makeComplex, summarize, flaws, cue, COACH, angle, I };
})(typeof window !== "undefined" ? window : globalThis);
