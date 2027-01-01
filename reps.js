// Comptage de répétitions et coach de mouvement, VUE DE FACE (téléphone en face de toi, corps entier visible).
// Repères MediaPipe (x, y normalisés, y vers le bas). Toutes les hauteurs sont en « longueurs de tronc ».
(function (G) {
  const I = { ls: 11, rs: 12, le: 13, re: 14, lw: 15, rw: 16, lh: 23, rh: 24, lk: 25, rk: 26, la: 27, ra: 28 };
  const VIS = 0.3;
  const vis = (p, v = VIS) => !!p && (p.visibility ?? 1) >= v;
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const avg = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  const medN = (buf, v, n = 3) => { buf.push(v); if (buf.length > n) buf.shift(); if (buf.length < n) return v; return buf.slice().sort((x, y) => x - y)[(n - 1) >> 1]; };
  const med3 = (buf, v) => medN(buf, v, 3);
  const angle = (a, b, c, asp) => {
    const v1 = [(a.x - b.x) * asp, a.y - b.y], v2 = [(c.x - b.x) * asp, c.y - b.y];
    const d = Math.hypot(...v1) * Math.hypot(...v2);
    return d ? Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / d))) * 180 / Math.PI : 180;
  };

  // Échelle du corps : la plus grande de la longueur du tronc et de 1,3 x la largeur d'épaules.
  // De face, la largeur d'épaules reste stable quand on se penche ; le tronc sert quand on se tourne un peu.
  let scEma = null;
  const smoothScale = s => { if (scEma == null || Math.abs(s - scEma) > scEma * 0.4) scEma = s; else scEma = scEma * 0.85 + s * 0.15; return scEma; };

  // Lit une pose : null si les épaules ne sont pas visibles. Les hanches et les genoux sont facultatifs.
  function read(lm, asp) {
    if (!lm) return null;
    const g = k => lm[I[k]];
    const ls = g("ls"), rs = g("rs");
    if (!vis(ls) || !vis(rs)) return null;
    const sw = Math.hypot((ls.x - rs.x) * asp, ls.y - rs.y);
    if (sw < 0.04) return null;
    const sh = mid(ls, rs);
    let hip = vis(g("lh"), 0.25) && vis(g("rh"), 0.25) ? mid(g("lh"), g("rh")) : null;
    let torso = hip ? Math.hypot((sh.x - hip.x) * asp, sh.y - hip.y) : 0;
    if (torso > sw * 2.3) { hip = null; torso = 0; }          // hanches mal placées
    const scale = smoothScale(Math.max(torso, sw * 1.3));
    const hipY = hip ? hip.y : sh.y + scale;
    const wr = (w, s) => (vis(w) ? (s.y - w.y) / scale : -9);
    const out = { sh, hip: hip || { x: sh.x, y: hipY }, torso: scale, scale, sw };
    out.lean = hip ? Math.abs(Math.atan2((sh.x - hip.x) * asp, hip.y - sh.y)) * 180 / Math.PI : 0;   // penché sur le côté
    out.shAsym = Math.abs(ls.y - rs.y) / scale;
    out.hL = wr(g("lw"), ls); out.hR = wr(g("rw"), rs);
    out.eL = vis(g("le")) && vis(g("lw")) ? angle(ls, g("le"), g("lw"), asp) : 0;
    out.eR = vis(g("re")) && vis(g("rw")) ? angle(rs, g("re"), g("rw"), asp) : 0;
    const wl = vis(g("lw")) ? g("lw") : null, wrr = vis(g("rw")) ? g("rw") : null;
    const wmid = wl && wrr ? mid(wl, wrr) : wl || wrr;
    out.wm = wmid ? (hipY - wmid.y) / scale : -9;               // poignets au-dessus des hanches
    out.cy = (sh.y + hipY) / 2;                                   // hauteur du corps (pour les squats)
    const kn = vis(g("lk")) && vis(g("rk")) ? mid(g("lk"), g("rk")) : null;
    out.kneeDrop = kn ? (kn.y - hipY) / scale : 9;
    out.hipAng = 180;
    return out;
  }

  // Compteur à deux seuils (hystérésis) : « haut » puis retour « bas » = 1 répétition.
  function makeSig(cfg) {
    let state = "down", ema = null, cur = null, lastEnd = -9, t0 = null;
    const buf = [], reps = [];
    return {
      reps,
      get value() { return ema; },
      update(t, p) {
        if (!p) return null;
        const raw = cfg.sig(p);
        if (raw < -5) return null;
        const v = medN(buf, raw, cfg.win || 5);                   // écarte les pics de une ou deux images
        ema = ema == null ? v : ema * 0.5 + v * 0.5;
        if (state === "down" && ema > cfg.up && t - lastEnd > 0.3) {
          state = "up";
          cur = { start: t0 ?? t, upAt: t, peak: ema, peakT: t, lean: p.lean, hipAng: 180, elbow: 0, asym: p.shAsym, arm: cfg.arm(p), drop: 9 };
        }
        if (state === "up") {
          if (ema >= cur.peak) { cur.peak = ema; cur.peakT = t; }
          if (ema > 0.8 * cur.peak && cur.peak > 0.5) {            // plateau haut : on garde le coude le plus tendu
            const arm = cfg.arm(p);
            const el = arm === "L" ? p.eL : arm === "R" ? p.eR : Math.min(p.eL || 180, p.eR || 180);
            if (el > cur.elbow) cur.elbow = el;
          }
          cur.lean = Math.max(cur.lean, p.lean); cur.asym = Math.max(cur.asym, p.shAsym);
          if (ema < cfg.down) {
            state = "down"; lastEnd = t; t0 = t;
            if (t - cur.upAt < (cfg.dwell || 0.3) || cur.peak < (cfg.minPeak || 0)) { cur = null; return null; }   // simple parasite, pas une répétition
            cur.end = t; cur.dur = t - cur.start;
            cur.dbg = `pic ${cur.peak.toFixed(2)} · coude ${Math.round(cur.elbow)}° · penché ${Math.round(cur.lean)}° · ${cur.dur.toFixed(1)} s`;
            reps.push(cur); const r = cur; cur = null; return r;
          }
        }
        return null;
      },
    };
  }
  const best = p => Math.max(p.hL, p.hR);
  const CFG = {
    press: { up: 0.6, down: 0.35, dwell: 0.35, sig: best, arm: p => (p.hL >= p.hR ? "L" : "R") },
    swing: { up: 0.5, down: 0.3, dwell: 0.2, win: 3, minPeak: 0.6, sig: p => p.wm, arm: () => "LR" },
    clean: { up: -0.35, down: -0.8, dwell: 0.2, win: 3, sig: best, arm: p => (p.hL >= p.hR ? "L" : "R") },
    snatch: { up: 0.6, down: -0.3, dwell: 0.3, sig: best, arm: p => (p.hL >= p.hR ? "L" : "R") },
  };
  const makeCounter = mode => makeSig(CFG[mode] || CFG.press);
  const makeTech = kind => makeSig(CFG[kind] || CFG.press);

  // Complexe ABC.
  // 2 kettlebells : 2 cleans, 1 press, 3 front squats.
  // 1 kettlebell : (press gauche, press droit, 2 squats) deux fois, soit 4 presses et 4 squats.
  // Le tour est rendu après le dernier squat. Les squats ne comptent qu'après le press de leur phase.
  // Le squat se mesure par la descente du corps (épaules et hanches) par rapport à ta position debout.
  function makeComplex(kb) {
    const one = kb === 1;
    const phases = one ? [["p", 2], ["s", 2], ["p", 2], ["s", 2]] : [["p", 1], ["s", 3]];
    const prog = { press: 0, squat: 0, P: one ? 4 : 1, S: one ? 4 : 3 };
    const hp = [], cyb = [], cyLog = [];
    let ph = 0, inPh = 0, ema = null, cyE = null, up = false, upAt = 0, low = false, dMax = 0, curDepth = 0;
    let pkNow = -9, elNow = 0, lagNow = 0, lean = 0, asym = 0, tStart = null, lastEv = null;
    let presses = [], depths = [], lag = 0;
    const reset = () => {
      ph = 0; inPh = 0; up = false; low = false; dMax = 0; pkNow = -9; elNow = 0; lagNow = 0; lean = 0; asym = 0; lag = 0;
      tStart = null; lastEv = null; presses = []; depths = []; prog.press = 0; prog.squat = 0;
    };
    const next = () => { inPh++; if (inPh >= phases[ph][1]) { ph++; inPh = 0; } };
    return {
      prog,
      reset,
      get value() { return ema; },
      get depth() { return curDepth; },
      update(t, p) {
        if (!p) return null;
        if (lastEv != null && t - lastEv > 20) reset();            // tour abandonné : on repart de zéro
        lean = Math.max(lean, p.lean); asym = Math.max(asym, p.shAsym);
        // descente du corps, mesurée depuis la position la plus haute des 15 dernières secondes
        const cy = med3(cyb, p.cy);
        cyE = cyE == null ? cy : cyE * 0.5 + cy * 0.5;
        cyLog.push([t, cyE]); while (cyLog.length && t - cyLog[0][0] > 15) cyLog.shift();
        let base = Infinity; for (const e of cyLog) if (e[1] < base) base = e[1];
        const d = (cyE - base) / p.scale; curDepth = d;
        if (ph >= phases.length) return null;

        if (phases[ph][0] === "p") {
          const vL = p.hL > -5, vR = p.hR > -5;
          if (!vL && !vR) return null;
          const pr = vL && vR ? (one ? Math.max(p.hL, p.hR) : (p.hL + p.hR) / 2) : vL ? p.hL : p.hR;
          const pv = medN(hp, pr, 5); ema = ema == null ? pv : ema * 0.5 + pv * 0.5;
          if (!up && ema > 0.5) { up = true; upAt = t; pkNow = ema; elNow = 0; lagNow = 0; if (tStart == null) tStart = t; }
          if (up) {
            if (ema >= pkNow) { pkNow = ema; lagNow = !one && vL && vR ? Math.abs(p.hL - p.hR) : 0; }
            if (ema > 0.8 * pkNow && pkNow > 0.5) {
              const el = one ? Math.max(p.eL, p.eR) : Math.min(p.eL || 180, p.eR || 180);
              if (el > elNow) elNow = el;
            }
            if (ema < 0.3) {
              up = false;
              if (t - upAt >= 0.35) { presses.push({ pk: pkNow, el: elNow }); lag = Math.max(lag, lagNow); prog.press++; lastEv = t; next(); }
            }
          }
          return null;
        }

        // phase des squats
        if (!low && d > 0.42) { low = true; dMax = d; }
        if (low) {
          dMax = Math.max(dMax, d);
          if (d < 0.18) { low = false; depths.push(dMax); prog.squat++; lastEv = t; next(); }
        }
        if (ph >= phases.length) {
          const els = presses.map(x => x.el).filter(Boolean);
          const r = {
            peak: Math.min(...presses.map(x => x.pk)), elbow: els.length ? Math.min(...els) : 0, lean, asym, lag,
            depth: Math.min(...depths), drop: 9, hipAng: 180, dur: t - (tStart ?? t), arm: "LR",
          };
          r.dbg = `press ${r.peak.toFixed(2)} · coude ${Math.round(r.elbow)}° · squat ${r.depth.toFixed(2)} · penché ${Math.round(lean)}°`;
          reset();
          return r;
        }
        return null;
      },
    };
  }

  // Défauts d'une répétition, vue de face (fm : press, abc, tclean, tpress, tswing, tsnatch).
  function flaws(fm, r) {
    const f = [];
    if (fm === "press" || fm === "tpress") {
      if (r.peak < 0.9 || (r.elbow && r.elbow < 150)) f.push("lockout");
      if (r.lean > 12) f.push("cote");
    } else if (fm === "abc") {
      if (r.peak < 0.9 || (r.elbow && r.elbow < 150)) f.push("lockout");
      if (r.lean > 12) f.push("cote");
      if (r.depth != null && r.depth < 0.75) f.push("squat");
      if (r.lag > 0.4) f.push("inegal");
    } else if (fm === "tswing") {
      if (r.peak > 1.2) f.push("bras");
      if (r.lean > 10) f.push("cote");
    } else if (fm === "tclean") {
      if (r.peak < -0.45) f.push("rack");
      if (r.lean > 12) f.push("cote");
    } else if (fm === "tsnatch") {
      if (r.peak < 0.9 || (r.elbow && r.elbow < 150)) f.push("lockout");
      if (r.lean > 12) f.push("cote");
    }
    return f;
  }
  const COACH = {
    lockout: { say: "Verrouille le bras", short: "lockout incomplet", why: "Un bras tendu au-dessus de l'épaule porte la charge sur les os, pas sur l'épaule.", how: ["Pousse jusqu'à ce que le coude soit tendu et le poignet au-dessus de l'épaule.", "Pause d'une demi-seconde en haut, biceps près de l'oreille."] },
    cote: { say: "Reste bien droit", short: "penché sur le côté", why: "Un tronc penché sur le côté déplace la charge et fatigue le bas du dos.", how: ["Garde les deux épaules à la même hauteur.", "Serre les fessiers et gaine les abdos avant de pousser."] },
    inegal: { say: "Monte les deux bras ensemble", short: "bras inégaux", why: "Un bras qui monte plus tard que l'autre déséquilibre le mouvement et l'épaule.", how: ["Pousse les deux kettlebells en même temps.", "Si un côté traîne, baisse la charge."] },
    squat: { say: "Descends plus bas", short: "squat trop haut", why: "Un squat plus profond travaille mieux les jambes et garde le torse vertical avec la charge au rack.", how: ["Descends jusqu'à ce que les hanches arrivent au niveau des genoux.", "Garde les coudes serrés et la charge contre la poitrine."] },
    bras: { say: "Ne tire pas avec les bras", short: "bras trop hauts", why: "Dans le swing, la kettlebell monte par la poussée des hanches, pas par les bras.", how: ["Laisse la kettlebell monter jusqu'à hauteur de poitrine.", "Les bras restent détendus, la poussée vient des hanches."] },
    rack: { say: "Monte au rack", short: "rack incomplet", why: "La kettlebell doit se poser contre la poitrine pour que la suite du mouvement soit stable.", how: ["Ramène le coude contre le corps et pose la cloche sur l'avant-bras.", "Poignet droit, cloche au niveau de la poitrine."] },
    fatigue: { say: "Garde le tempo", short: "ralentissement", why: "Tu ralentis en fin de série : la technique s'effrite quand la fatigue arrive.", how: ["Prends une charge ou un volume qui te laisse garder le même rythme.", "Arrête la série dès que le tempo chute."] },
    asym: { say: "Épaules à plat", short: "épaules inclinées", why: "Des épaules inégales déséquilibrent le mouvement.", how: ["Garde les deux épaules à la même hauteur.", "Rentre le menton et allonge la nuque."] },
    // anciennes clés (vue de profil), gardées pour les schémas déjà présents
    cambre: { say: "Garde le tronc gainé", short: "dos cambré", why: "Se pencher en arrière pour finir la rep donne du jeu au bas du dos.", how: ["Serre les fessiers et les abdos avant de pousser.", "Garde les côtes vers le bas, regard droit devant."] },
    hanches: { say: "Verrouille les hanches", short: "hanches non verrouillées", why: "Finir debout, fessiers serrés, donne la puissance du swing et protège le dos.", how: ["Termine chaque swing droit comme un piquet.", "Serre les fessiers en haut, sans te pencher en arrière."] },
    loin: { say: "Protège ton dos", short: "dos penché", why: "Un tronc trop incliné à la fin du mouvement charge le bas du dos.", how: ["Finis grand, hanches sous les épaules.", "Évite de te pencher en arrière pour récupérer la cloche."] },
  };
  const ORDER = ["lockout", "cote", "inegal", "cambre", "loin", "squat", "bras", "hanches", "rack", "fatigue", "asym"];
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
