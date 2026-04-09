const STORAGE_KEY = "vm-sim-pwa-dynamic-v2";

const CASES = [
  {
    id: "ards",
    title: "SDRA moderada",
    summary: "Foco em proteção pulmonar, Pplat, driving pressure e PEEP.",
    goals: ["Driving pressure ≤ 15", "Pplat ≤ 30", "Melhorar oxigenação com segurança"],
    profile: {
      compliance: 26,
      resistance: 9,
      obstructive: false,
      intrinsicPeepBase: 0,
      baseHR: 104,
      baseMAP: 74,
      baseEtCO2: 33,
      hypoxemiaPenalty: 5,
      driveBase: 5
    },
    defaults: {
      mode: "VCV", rr: 22, peep: 10, fio2: 0.6, vt: 420,
      ps: 10, pinsp: 18, inspFlow: 50, trigger: 1.5, cycling: 25, riseTime: 0.15, patientDrive: 6
    }
  },
  {
    id: "copd",
    title: "DPOC exacerbado",
    summary: "Foco em auto-PEEP, tempo expiratório e disparo ineficaz.",
    goals: ["Reduzir auto-PEEP", "Evitar empilhamento", "Melhorar sincronia"],
    profile: {
      compliance: 58,
      resistance: 20,
      obstructive: true,
      intrinsicPeepBase: 2,
      baseHR: 112,
      baseMAP: 80,
      baseEtCO2: 47,
      hypoxemiaPenalty: 2,
      driveBase: 7
    },
    defaults: {
      mode: "PSV", rr: 18, peep: 5, fio2: 0.35, vt: 500,
      ps: 12, pinsp: 16, inspFlow: 40, trigger: 2.5, cycling: 35, riseTime: 0.12, patientDrive: 7
    }
  },
  {
    id: "cardio",
    title: "Edema agudo cardiogênico",
    summary: "Foco em oxigenação, pressão positiva e redução do esforço.",
    goals: ["Melhorar SpO₂", "Reduzir esforço", "Usar PEEP de forma coerente"],
    profile: {
      compliance: 38,
      resistance: 10,
      obstructive: false,
      intrinsicPeepBase: 0,
      baseHR: 118,
      baseMAP: 86,
      baseEtCO2: 31,
      hypoxemiaPenalty: 3,
      driveBase: 6
    },
    defaults: {
      mode: "PCV", rr: 20, peep: 8, fio2: 0.5, vt: 450,
      ps: 10, pinsp: 16, inspFlow: 50, trigger: 1.2, cycling: 25, riseTime: 0.10, patientDrive: 6
    }
  },
  {
    id: "asthma",
    title: "Asma grave",
    summary: "Foco em resistência elevada, hiperinsuflação dinâmica e fluxo expiratório.",
    goals: ["Reduzir aprisionamento aéreo", "Permitir expiração adequada", "Evitar pressão excessiva"],
    profile: {
      compliance: 52,
      resistance: 24,
      obstructive: true,
      intrinsicPeepBase: 1.5,
      baseHR: 122,
      baseMAP: 82,
      baseEtCO2: 44,
      hypoxemiaPenalty: 3,
      driveBase: 8
    },
    defaults: {
      mode: "VCV", rr: 14, peep: 5, fio2: 0.4, vt: 420,
      ps: 10, pinsp: 18, inspFlow: 65, trigger: 2.0, cycling: 30, riseTime: 0.12, patientDrive: 8
    }
  }
];

const DEFAULT_INSTITUTION = {
  institutionName: "VM Sim Lab",
  programName: "Piloto iPhone/iPad",
  city: "Goiânia",
  country: "Brasil",
  targetAudience: "Intensivistas, residentes e fisioterapeutas",
  disclaimer: "Ferramenta educacional. Não destinada a uso clínico real."
};

const STATE = loadState() || {
  activeTab: "simulador",
  currentCaseId: "ards",
  settings: structuredClone(CASES[0].defaults),
  feedbacks: [],
  institution: structuredClone(DEFAULT_INSTITUTION)
};

let pressureCanvas, flowCanvas, volumeCanvas, pvLoopCanvas, fvLoopCanvas;
let timer = null;
let phaseTick = 0;

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(STATE));
}

function loadState() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function currentCase() {
  return CASES.find(c => c.id === STATE.currentCaseId) || CASES[0];
}

function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function round1(x) { return Math.round(x * 10) / 10; }

function deriveSimulation() {
  const c = currentCase();
  const p = c.profile;
  const s = STATE.settings;

  const C = p.compliance; // mL/cmH2O
  const R = p.resistance; // cmH2O/L/s
  const tau = Math.max(0.12, R * (C / 1000)); // sec
  const cycle = Math.max(1.4, 60 / Math.max(8, s.rr));

  let Ti;
  const inspFlowLps = Math.max(0.25, s.inspFlow / 60); // L/s
  if (s.mode === "VCV") {
    Ti = clamp((s.vt / 1000) / inspFlowLps, 0.45, cycle - 0.35);
  } else if (s.mode === "PCV") {
    Ti = clamp(0.28 * cycle + 0.22, 0.60, 1.35);
  } else {
    const cyclingFrac = clamp(s.cycling / 100, 0.10, 0.70);
    Ti = clamp(-tau * Math.log(cyclingFrac), 0.40, cycle * 0.55);
  }
  const Te = Math.max(0.25, cycle - Ti);

  let vtDelivered;
  if (s.mode === "VCV") {
    vtDelivered = s.vt;
  } else if (s.mode === "PCV") {
    vtDelivered = C * s.pinsp * (1 - Math.exp(-Math.max(0.10, Ti - s.riseTime * 0.25) / tau));
  } else {
    const driveBoost = 0.82 + s.patientDrive * 0.04;
    vtDelivered = C * s.ps * (1 - Math.exp(-Ti / tau)) * driveBoost;
  }
  vtDelivered = clamp(vtDelivered, 180, 900);

  const airTrap = clamp((3 * tau - Te) / Math.max(0.2, 3 * tau), 0, 1.4);
  let autoPeep = p.intrinsicPeepBase + (p.obstructive ? 1 : 0.2) * airTrap * (4 + Math.max(0, s.rr - 14) * 0.25 + vtDelivered / 260);
  autoPeep = round1(clamp(autoPeep, 0, 12));

  let pplat;
  if (s.mode === "VCV") pplat = s.peep + (vtDelivered / C) + autoPeep * 0.12;
  else if (s.mode === "PCV") pplat = s.peep + s.pinsp * 0.92 + autoPeep * 0.10;
  else pplat = s.peep + s.ps * 0.82 + autoPeep * 0.10;
  pplat = round1(clamp(pplat, 5, 40));

  let pip;
  if (s.mode === "VCV") pip = pplat + R * inspFlowLps + (s.patientDrive > 7 && s.inspFlow < 40 ? 2 : 0);
  else if (s.mode === "PCV") pip = s.peep + s.pinsp + autoPeep * 0.15;
  else pip = s.peep + s.ps + autoPeep * 0.12;
  pip = round1(clamp(pip, 5, 45));

  const driving = round1(clamp(pplat - s.peep, 0, 30));
  const minuteVent = (vtDelivered / 1000) * s.rr;
  const spo2 = clamp(Math.round(86 + s.fio2 * 12 + s.peep * 0.45 - p.hypoxemiaPenalty - Math.max(0, driving - 15) * 0.6 - Math.max(0, autoPeep - 3) * 0.55), 75, 100);
  const etco2 = clamp(Math.round(p.baseEtCO2 + (p.obstructive ? 4 : 0) + autoPeep * 1.2 - minuteVent * 1.3), 20, 80);
  const hr = clamp(Math.round(p.baseHR + Math.max(0, 92 - spo2) * 1.2 + s.patientDrive * 1.1 + Math.max(0, autoPeep - 2) * 1.6), 40, 180);
  const map = clamp(Math.round(p.baseMAP - Math.max(0, s.peep - 10) * 1.5 - Math.max(0, pip - 30) * 0.55 + (spo2 < 88 ? -4 : 0)), 35, 130);
  const rrTotal = clamp(Math.round(s.rr + (s.mode === "PSV" ? s.patientDrive * 0.35 : 0) + (autoPeep > 4 ? 2 : 0)), 8, 45);

  const asynchronies = [];
  if ((p.obstructive && autoPeep >= 4 && s.trigger >= 2.0) || (autoPeep >= 6 && s.trigger >= 1.5)) {
    asynchronies.push({
      type: "Disparo ineficaz",
      severity: autoPeep > 6 ? "alta" : "moderada",
      fix: "Reduzir auto-PEEP, aumentar tempo expiratório e facilitar trigger."
    });
  }
  if (s.mode === "VCV" && s.inspFlow < 40 && s.patientDrive >= 6) {
    asynchronies.push({
      type: "Duplo disparo / flow starvation",
      severity: "moderada",
      fix: "Aumentar fluxo inspiratório, revisar VT/Ti e conforto ventilatório."
    });
  }
  if (s.mode === "PSV" && s.cycling >= 45 && s.patientDrive >= 5) {
    asynchronies.push({
      type: "Cycling precoce",
      severity: "moderada",
      fix: "Reduzir cycling-off para prolongar Ti mecânico."
    });
  }
  if (s.mode === "PSV" && s.cycling <= 15 && s.patientDrive <= 4) {
    asynchronies.push({
      type: "Cycling tardio",
      severity: "moderada",
      fix: "Aumentar cycling-off ou reduzir suporte/tempo inspiratório."
    });
  }
  if (s.trigger <= 0.8) {
    asynchronies.push({
      type: "Auto-disparo",
      severity: "baixa",
      fix: "Tornar trigger menos sensível e revisar vazamentos."
    });
  }

  const alarms = [
    { label: "Driving pressure > 15", state: driving > 15 ? "warn" : "ok" },
    { label: "Pplat > 30", state: pplat > 30 ? "bad" : "ok" },
    { label: "Auto-PEEP > 4", state: autoPeep > 4 ? "warn" : "ok" },
    { label: "SpO₂ < 92%", state: spo2 < 92 ? "warn" : "ok" }
  ];

  const waveform = buildWaveforms({
    mode: s.mode,
    cycle, Ti, Te, tau, C, R,
    vtDelivered, peep: s.peep,
    pip, pplat,
    pinsp: s.pinsp,
    ps: s.ps,
    riseTime: s.riseTime,
    inspFlowLps,
    autoPeep,
    cycling: s.cycling,
    patientDrive: s.patientDrive
  });

  return {
    caseData: c,
    settings: s,
    C, R, tau, cycle, Ti, Te,
    vtDelivered: round1(vtDelivered),
    pip, pplat, driving, autoPeep,
    spo2, etco2, hr, map, rrTotal,
    asynchronies, alarms, waveform
  };
}

function buildWaveforms(cfg) {
  const dt = 0.02;
  const totalTime = cfg.cycle * 2;
  const samples = [];
  const oneCycle = [];
  const tauExp = Math.max(0.16, cfg.tau * 1.15);

  for (let t = 0; t <= totalTime; t += dt) {
    const tp = (t + phaseTick * 0.03) % cfg.cycle;
    const insp = tp < cfg.Ti;
    let pressure = cfg.peep;
    let flow = 0;
    let volume = 0;
    const driveWiggle = cfg.patientDrive >= 7 ? Math.sin((tp / cfg.cycle) * Math.PI * 2) * 0.12 : 0;

    if (insp) {
      if (cfg.mode === "VCV") {
        flow = cfg.inspFlowLps;
        volume = Math.min(cfg.vtDelivered, flow * tp * 1000);
        pressure = cfg.peep + volume / cfg.C + cfg.R * flow + driveWiggle;
      } else if (cfg.mode === "PCV") {
        const deltaP = cfg.pinsp * (1 - Math.exp(-tp / Math.max(0.05, cfg.riseTime)));
        pressure = cfg.peep + deltaP;
        volume = cfg.C * cfg.pinsp * (1 - Math.exp(-tp / cfg.tau));
        flow = (cfg.pinsp / cfg.R) * Math.exp(-tp / cfg.tau);
      } else {
        const assistP = cfg.ps * (1 - Math.exp(-tp / Math.max(0.05, cfg.riseTime)));
        pressure = cfg.peep + assistP;
        const driveFactor = 1 + cfg.patientDrive * 0.03;
        volume = cfg.C * cfg.ps * (1 - Math.exp(-tp / cfg.tau)) * driveFactor;
        flow = (cfg.ps / cfg.R) * Math.exp(-tp / cfg.tau) * driveFactor;
      }
    } else {
      const te = tp - cfg.Ti;
      const v0 = cfg.vtDelivered / 1000;
      const volL = Math.max(0, v0 * Math.exp(-te / tauExp));
      volume = volL * 1000;
      flow = -(v0 / tauExp) * Math.exp(-te / tauExp);
      pressure = cfg.peep + (volume / cfg.C) + cfg.autoPeep * Math.exp(-te / Math.max(0.12, tauExp * 1.2)) * 0.35;
    }

    const pt = { t, pressure, flow, volume };
    samples.push(pt);
    if (t <= cfg.cycle) oneCycle.push(pt);
  }

  return { samples, oneCycle };
}

function validationSummary() {
  const f = STATE.feedbacks;
  if (!f.length) return { total: 0, realism: 0, usability: 0, didactic: 0, recommend: 0 };
  const avg = key => +(f.reduce((a, b) => a + Number(b[key] || 0), 0) / f.length).toFixed(1);
  return {
    total: f.length,
    realism: avg("realismScore"),
    usability: avg("usabilityScore"),
    didactic: avg("didacticScore"),
    recommend: Math.round((f.filter(x => x.wouldRecommend).length / f.length) * 100)
  };
}

function render() {
  const sim = deriveSimulation();
  const c = sim.caseData;
  const v = validationSummary();

  document.getElementById("app").innerHTML = `
    <div class="app">
      <div class="hero">
        <span class="badge">PWA dinâmica corrigida</span>
        <h1>VM Sim</h1>
        <p>${c.summary}</p>
        <div class="install-note">
          <p><strong>Para instalar no iPhone/iPad:</strong> abra esta URL no Safari e use <span class="kbd">Compartilhar</span> → <span class="kbd">Adicionar à Tela de Início</span>.</p>
        </div>
      </div>

      <div class="nav">
        ${tabButton("simulador", "Simulador")}
        ${tabButton("casos", "Casos")}
        ${tabButton("piloto", "Piloto")}
        ${tabButton("instituicao", "Instituição")}
        ${tabButton("ajuda", "Ajuda iPhone/iPad")}
      </div>

      ${STATE.activeTab === "simulador" ? renderSimulator(sim) : ""}
      ${STATE.activeTab === "casos" ? renderCases() : ""}
      ${STATE.activeTab === "piloto" ? renderPilot(v) : ""}
      ${STATE.activeTab === "instituicao" ? renderInstitution() : ""}
      ${STATE.activeTab === "ajuda" ? renderHelp() : ""}
    </div>
  `;

  bindNav();
  bindSimulator();
  bindCases();
  bindPilot();
  bindInstitution();

  pressureCanvas = document.getElementById("pressureCanvas");
  flowCanvas = document.getElementById("flowCanvas");
  volumeCanvas = document.getElementById("volumeCanvas");
  pvLoopCanvas = document.getElementById("pvLoopCanvas");
  fvLoopCanvas = document.getElementById("fvLoopCanvas");
  startWaveLoop();
}

function tabButton(id, label) {
  return `<button class="${STATE.activeTab === id ? "active" : ""}" data-tab="${id}">${label}</button>`;
}

function metric(label, value, unit) {
  return `
    <div class="metric">
      <div class="metric-label">${label}</div>
      <div class="metric-value">${value}</div>
      <div class="small">${unit}</div>
    </div>
  `;
}

function renderSimulator(sim) {
  const s = sim.settings;
  const tutor = sim.asynchronies.length
    ? `${sim.asynchronies[0].type}: ${sim.asynchronies[0].fix}`
    : (sim.driving > 15
      ? "Driving pressure acima da meta. Reduza carga mecânica."
      : "Estado global aceitável para treino inicial.");

  return `
    <section class="panel">
      <h2>${sim.caseData.title}</h2>
      <p class="small">Objetivos: ${sim.caseData.goals.join(" • ")}</p>
      <p class="small">Modo atual: <strong>${s.mode}</strong> • C = ${sim.C} mL/cmH₂O • R = ${sim.R} cmH₂O/L/s • τ = ${round1(sim.tau)} s</p>
    </section>

    <section class="panel">
      <h2>Monitorização ventilatória</h2>
      <div class="grid four">
        ${metric("PIP", sim.pip, "cmH₂O")}
        ${metric("Pplat", sim.pplat, "cmH₂O")}
        ${metric("ΔP", sim.driving, "cmH₂O")}
        ${metric("VT exalado", sim.vtDelivered, "mL")}
        ${metric("PEEP total", round1(s.peep + sim.autoPeep), "cmH₂O")}
        ${metric("Auto-PEEP", sim.autoPeep, "cmH₂O")}
        ${metric("Ti", round1(sim.Ti), "s")}
        ${metric("Te", round1(sim.Te), "s")}
      </div>
    </section>

    <section class="panel">
      <h2>Sinais vitais do paciente</h2>
      <div class="grid five">
        ${metric("FC", sim.hr, "bpm")}
        ${metric("PAM", sim.map, "mmHg")}
        ${metric("SpO₂", sim.spo2, "%")}
        ${metric("EtCO₂", sim.etco2, "mmHg")}
        ${metric("RR total", sim.rrTotal, "irpm")}
      </div>
    </section>

    <section class="panel">
      <h2>Curvas ventilatórias</h2>
      <div class="canvas-wrap"><canvas id="pressureCanvas" width="1000" height="180"></canvas></div>
      <div class="canvas-wrap" style="margin-top:10px;"><canvas id="flowCanvas" width="1000" height="180"></canvas></div>
      <div class="canvas-wrap" style="margin-top:10px;"><canvas id="volumeCanvas" width="1000" height="180"></canvas></div>
    </section>

    <section class="panel">
      <h2>Loops</h2>
      <div class="grid two">
        <div class="canvas-wrap"><canvas id="pvLoopCanvas" width="480" height="280"></canvas></div>
        <div class="canvas-wrap"><canvas id="fvLoopCanvas" width="480" height="280"></canvas></div>
      </div>
    </section>

    <section class="panel">
      <h2>Controles ventilatórios</h2>
      <div class="controls">
        ${fieldSelect("mode", "Modo", ["VCV", "PCV", "PSV"], s.mode)}
        ${fieldNumber("rr", "Frequência respiratória", s.rr, 8, 40, 1)}
        ${fieldNumber("peep", "PEEP", s.peep, 0, 20, 1)}
        ${fieldNumber("fio2", "FiO₂", s.fio2, 0.21, 1, 0.01)}
        ${fieldNumber("vt", "VT alvo (mL)", s.vt, 250, 700, 10)}
        ${fieldNumber("inspFlow", "Fluxo inspiratório (L/min)", s.inspFlow, 20, 90, 1)}
        ${fieldNumber("pinsp", "Pressão inspiratória (cmH₂O)", s.pinsp, 5, 30, 1)}
        ${fieldNumber("ps", "Pressão de suporte (cmH₂O)", s.ps, 0, 25, 1)}
        ${fieldNumber("trigger", "Trigger (cmH₂O)", s.trigger, 0.5, 4, 0.1)}
        ${fieldNumber("cycling", "Cycling-off (%)", s.cycling, 10, 70, 1)}
        ${fieldNumber("riseTime", "Rise time (s)", s.riseTime, 0.05, 0.40, 0.01)}
        ${fieldNumber("patientDrive", "Drive do paciente (0–10)", s.patientDrive, 0, 10, 1)}
      </div>
      <div class="grid two" style="margin-top:12px;">
        <button id="btnResetCase" class="secondary">Resetar caso</button>
        <button id="btnExportPilotPacket">Exportar pacote do piloto</button>
      </div>
    </section>

    <section class="panel">
      <h2>Assincronias detectadas</h2>
      <div class="grid two">
        ${sim.asynchronies.length ? sim.asynchronies.map(a => `
          <div class="async-card">
            <strong>${a.type}</strong>
            <div class="tag">${a.severity}</div>
            <p>${a.fix}</p>
          </div>
        `).join("") : `<div class="async-card"><strong>Sem assincronia dominante</strong><p>Os parâmetros atuais não sugerem assincronia relevante.</p></div>`}
      </div>
    </section>

    <section class="panel">
      <h2>Tutor e alarmes</h2>
      <div class="card"><p>${tutor}</p></div>
      <hr class="sep" />
      <div class="grid two">
        ${sim.alarms.map(alarm => `
          <div class="alarm-card ${alarm.state === "ok" ? "ok-border" : alarm.state === "warn" ? "warn-border" : "bad-border"}">
            <strong>${alarm.state === "ok" ? "OK" : alarm.state === "warn" ? "Atenção" : "Crítico"}</strong>
            <p>${alarm.label}</p>
          </div>
        `).join("")}
      </div>
    </section>
  `;
}

function renderCases() {
  const c = currentCase();
  return `
    <section class="panel">
      <h2>Casos</h2>
      <div class="grid">
        ${CASES.map(item => `
          <div class="list-item">
            <strong>${item.title}</strong>
            <p>${item.summary}</p>
            <div class="tag">${item.goals.join(" • ")}</div>
            <div style="margin-top:10px;">
              <button class="${item.id === c.id ? 'secondary' : ''}" data-case="${item.id}">
                ${item.id === c.id ? 'Caso atual' : 'Selecionar'}
              </button>
            </div>
          </div>
        `).join("")}
      </div>
    </section>
  `;
}

function renderPilot(v) {
  const readiness = pilotReadiness(v);
  return `
    <section class="panel">
      <h2>Validação e piloto</h2>
      <div class="grid five">
        ${metric("Feedbacks", v.total, "")}
        ${metric("Realismo", v.realism || "—", "/5")}
        ${metric("Usabilidade", v.usability || "—", "/5")}
        ${metric("Didática", v.didactic || "—", "/5")}
        ${metric("Recomendação", v.recommend || 0, "%")}
      </div>
      <div class="sep"></div>
      <div class="card"><strong>Prontidão:</strong> ${readiness.label}</div>
    </section>

    <section class="panel">
      <h2>Feedback estruturado</h2>
      <div class="controls">
        ${fieldSelect("fbRole", "Função", ["Intensivista", "Fisioterapeuta", "Preceptor", "Residente", "Outro"], "Intensivista")}
        ${fieldNumber("fbRealism", "Realismo (1–5)", 4, 1, 5, 1)}
        ${fieldNumber("fbUsability", "Usabilidade (1–5)", 4, 1, 5, 1)}
        ${fieldNumber("fbDidactic", "Didática (1–5)", 4, 1, 5, 1)}
      </div>
      <div class="field" style="margin-top:12px;">
        <label>Recomendaria?</label>
        <select id="fbRecommend"><option value="yes">Sim</option><option value="no">Não</option></select>
      </div>
      <div class="field" style="margin-top:12px;">
        <label>Pontos fortes</label>
        <textarea id="fbStrengths" rows="3"></textarea>
      </div>
      <div class="field" style="margin-top:12px;">
        <label>Principal preocupação</label>
        <textarea id="fbConcern" rows="3"></textarea>
      </div>
      <div class="field" style="margin-top:12px;">
        <label>Sugestão prioritária</label>
        <textarea id="fbSuggestion" rows="3"></textarea>
      </div>
      <div class="grid two" style="margin-top:12px;">
        <button id="btnSaveFeedback">Salvar feedback</button>
        <button id="btnExportFeedbackCsv" class="secondary">Exportar feedback CSV</button>
      </div>
      <div style="margin-top:10px;">
        <button id="btnExportValidationJson" class="ghost">Exportar resumo JSON</button>
      </div>
    </section>
  `;
}

function renderInstitution() {
  const i = STATE.institution;
  return `
    <section class="panel">
      <h2>Instituição</h2>
      <div class="controls">
        ${fieldText("instName", "Instituição", i.institutionName)}
        ${fieldText("instProgram", "Programa", i.programName)}
        ${fieldText("instCity", "Cidade", i.city)}
        ${fieldText("instCountry", "País", i.country)}
      </div>
      <div class="field" style="margin-top:12px;">
        <label>Público-alvo</label>
        <input id="instAudience" value="${escapeHtml(i.targetAudience)}" />
      </div>
      <div class="field" style="margin-top:12px;">
        <label>Disclaimer</label>
        <textarea id="instDisclaimer" rows="3">${escapeHtml(i.disclaimer)}</textarea>
      </div>
      <div class="grid two" style="margin-top:12px;">
        <button id="btnSaveInstitution">Salvar perfil institucional</button>
        <button id="btnResetInstitution" class="secondary">Restaurar padrão</button>
      </div>
    </section>
  `;
}

function renderHelp() {
  return `
    <section class="panel">
      <h2>Ajuda iPhone/iPad</h2>
      <div class="card">
        <p><strong>1.</strong> publique esta pasta em uma URL HTTPS</p>
        <p><strong>2.</strong> abra a URL no Safari</p>
        <p><strong>3.</strong> toque em <span class="kbd">Compartilhar</span></p>
        <p><strong>4.</strong> escolha <span class="kbd">Adicionar à Tela de Início</span></p>
      </div>
      <hr class="sep" />
      <div class="card">
        <p><strong>Esta versão corrige:</strong> resposta dinâmica das curvas, loops, vitais e assincronias.</p>
      </div>
    </section>
  `;
}

function fieldNumber(id, label, value, min, max, step) {
  return `
    <div class="field">
      <label>${label}</label>
      <input id="${id}" type="number" value="${value}" min="${min}" max="${max}" step="${step}" />
    </div>
  `;
}

function fieldText(id, label, value) {
  return `
    <div class="field">
      <label>${label}</label>
      <input id="${id}" value="${escapeHtml(value)}" />
    </div>
  `;
}

function fieldSelect(id, label, options, current) {
  return `
    <div class="field">
      <label>${label}</label>
      <select id="${id}">
        ${options.map(opt => `<option value="${opt}" ${opt === current ? "selected" : ""}>${opt}</option>`).join("")}
      </select>
    </div>
  `;
}

function bindNav() {
  document.querySelectorAll("[data-tab]").forEach(el => {
    el.addEventListener("click", () => {
      STATE.activeTab = el.getAttribute("data-tab");
      saveState();
      render();
    });
  });
}

function bindCases() {
  document.querySelectorAll("[data-case]").forEach(el => {
    el.addEventListener("click", () => {
      const id = el.getAttribute("data-case");
      const c = CASES.find(x => x.id === id);
      if (!c) return;
      STATE.currentCaseId = c.id;
      STATE.settings = structuredClone(c.defaults);
      STATE.activeTab = "simulador";
      saveState();
      render();
    });
  });
}

function bindSimulator() {
  const bind = (id, key, parser = Number) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", () => {
      STATE.settings[key] = parser(el.value);
      saveState();
      render();
    });
  };

  bind("mode", "mode", v => v);
  bind("rr", "rr");
  bind("peep", "peep");
  bind("fio2", "fio2");
  bind("vt", "vt");
  bind("inspFlow", "inspFlow");
  bind("pinsp", "pinsp");
  bind("ps", "ps");
  bind("trigger", "trigger");
  bind("cycling", "cycling");
  bind("riseTime", "riseTime");
  bind("patientDrive", "patientDrive");

  const reset = document.getElementById("btnResetCase");
  if (reset) reset.addEventListener("click", () => {
    STATE.settings = structuredClone(currentCase().defaults);
    saveState();
    render();
  });

  const exportPacket = document.getElementById("btnExportPilotPacket");
  if (exportPacket) exportPacket.addEventListener("click", exportPilotPacket);
}

function bindPilot() {
  const save = document.getElementById("btnSaveFeedback");
  if (save) {
    save.addEventListener("click", () => {
      const submission = {
        id: `fb-${Date.now()}`,
        submittedAtIso: new Date().toISOString(),
        specialistRole: document.getElementById("fbRole").value,
        realismScore: Number(document.getElementById("fbRealism").value),
        usabilityScore: Number(document.getElementById("fbUsability").value),
        didacticScore: Number(document.getElementById("fbDidactic").value),
        wouldRecommend: document.getElementById("fbRecommend").value === "yes",
        strengths: document.getElementById("fbStrengths").value,
        mainConcern: document.getElementById("fbConcern").value,
        prioritySuggestion: document.getElementById("fbSuggestion").value
      };
      STATE.feedbacks.unshift(submission);
      STATE.feedbacks = STATE.feedbacks.slice(0, 200);
      saveState();
      alert("Feedback salvo.");
      render();
    });
  }

  const csv = document.getElementById("btnExportFeedbackCsv");
  if (csv) csv.addEventListener("click", exportFeedbackCsv);

  const jsonBtn = document.getElementById("btnExportValidationJson");
  if (jsonBtn) jsonBtn.addEventListener("click", exportValidationJson);
}

function bindInstitution() {
  const saveBtn = document.getElementById("btnSaveInstitution");
  if (saveBtn) {
    saveBtn.addEventListener("click", () => {
      STATE.institution = {
        institutionName: document.getElementById("instName").value,
        programName: document.getElementById("instProgram").value,
        city: document.getElementById("instCity").value,
        country: document.getElementById("instCountry").value,
        targetAudience: document.getElementById("instAudience").value,
        disclaimer: document.getElementById("instDisclaimer").value
      };
      saveState();
      alert("Perfil institucional salvo.");
      render();
    });
  }

  const resetBtn = document.getElementById("btnResetInstitution");
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      STATE.institution = structuredClone(DEFAULT_INSTITUTION);
      saveState();
      render();
    });
  }
}

function pilotReadiness(v) {
  const checks = [
    v.total >= 3,
    v.realism >= 4,
    v.usability >= 4,
    v.didactic >= 4
  ].filter(Boolean).length;

  if (checks === 4) return { label: "pronto para piloto" };
  if (checks >= 2) return { label: "quase pronto" };
  return { label: "em ajuste" };
}

function exportFeedbackCsv() {
  const header = [
    "submittedAtIso", "specialistRole", "realismScore", "usabilityScore", "didacticScore",
    "wouldRecommend", "strengths", "mainConcern", "prioritySuggestion"
  ];
  const rows = STATE.feedbacks.map(item => [
    item.submittedAtIso,
    item.specialistRole,
    String(item.realismScore),
    String(item.usabilityScore),
    String(item.didacticScore),
    item.wouldRecommend ? "yes" : "no",
    csvEscape(item.strengths),
    csvEscape(item.mainConcern),
    csvEscape(item.prioritySuggestion)
  ]);
  const csv = [header.join(","), ...rows.map(r => r.join(","))].join("\n");
  downloadText(csv, "vm-sim-feedback.csv", "text/csv");
}

function exportValidationJson() {
  downloadText(JSON.stringify(validationSummary(), null, 2), "vm-sim-validation-summary.json", "application/json");
}

function exportPilotPacket() {
  const sim = deriveSimulation();
  const packet = {
    release: {
      appName: "VM Sim",
      releaseTag: "v2-dynamic-pwa",
      channel: "pwa_static_https",
      buildDateIso: new Date().toISOString().slice(0, 10)
    },
    institution: STATE.institution,
    currentCase: currentCase().title,
    ventilation: {
      mode: STATE.settings.mode,
      rr: STATE.settings.rr,
      peep: STATE.settings.peep,
      fio2: STATE.settings.fio2,
      vt: STATE.settings.vt,
      inspFlow: STATE.settings.inspFlow,
      pinsp: STATE.settings.pinsp,
      ps: STATE.settings.ps
    },
    derived: {
      pip: sim.pip,
      pplat: sim.pplat,
      driving: sim.driving,
      autoPeep: sim.autoPeep,
      spo2: sim.spo2,
      etco2: sim.etco2,
      hr: sim.hr,
      map: sim.map,
      rrTotal: sim.rrTotal
    },
    asynchronies: sim.asynchronies,
    validation: validationSummary(),
    exportedAtIso: new Date().toISOString()
  };
  downloadText(JSON.stringify(packet, null, 2), "vm-sim-pilot-packet.json", "application/json");
}

function downloadText(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function csvEscape(value) {
  const safe = String(value || "").replaceAll('"', '""');
  return `"${safe}"`;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function startWaveLoop() {
  if (timer) clearInterval(timer);
  drawAll();
  timer = setInterval(() => {
    phaseTick += 1;
    drawAll();
  }, 120);
}

function drawAll() {
  const sim = deriveSimulation();
  drawTimeWave(pressureCanvas, sim.waveform.samples, "pressure", 0, 40, "Pressão");
  drawTimeWave(flowCanvas, sim.waveform.samples, "flow", -2.5, 2.5, "Fluxo");
  drawTimeWave(volumeCanvas, sim.waveform.samples, "volume", 0, 900, "Volume");
  drawLoop(pvLoopCanvas, sim.waveform.oneCycle, "volume", "pressure", 0, 900, 0, 40, "Loop pressão-volume");
  drawLoop(fvLoopCanvas, sim.waveform.oneCycle, "volume", "flow", 0, 900, -2.5, 2.5, "Loop fluxo-volume");
}

function drawTimeWave(canvas, samples, key, minY, maxY, label) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#0b1220";
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = "rgba(148,163,184,0.12)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 5; i++) {
    const y = (h / 5) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  ctx.strokeStyle = key === "pressure" ? "#60a5fa" : key === "flow" ? "#34d399" : "#fbbf24";
  ctx.lineWidth = 3;
  ctx.beginPath();
  samples.forEach((pt, i) => {
    const x = (i / Math.max(1, samples.length - 1)) * w;
    const value = pt[key];
    const y = h - ((value - minY) / (maxY - minY)) * h;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.fillStyle = "#94a3b8";
  ctx.font = "12px sans-serif";
  ctx.fillText(label, 12, 18);
}

function drawLoop(canvas, samples, xKey, yKey, minX, maxX, minY, maxY, label) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#0b1220";
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = "rgba(148,163,184,0.12)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = (h / 4) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  for (let i = 0; i <= 4; i++) {
    const x = (w / 4) * i;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }

  ctx.strokeStyle = yKey === "pressure" ? "#c084fc" : "#fb7185";
  ctx.lineWidth = 3;
  ctx.beginPath();
  samples.forEach((pt, i) => {
    const x = ((pt[xKey] - minX) / (maxX - minX)) * w;
    const y = h - ((pt[yKey] - minY) / (maxY - minY)) * h;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.fillStyle = "#94a3b8";
  ctx.font = "12px sans-serif";
  ctx.fillText(label, 12, 18);
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

render();
