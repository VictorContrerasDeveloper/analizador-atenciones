const state = {
  allRecords: [],
  filtered: [],
  filteredAllStatuses: [],
  metadata: null,
  analysis: null,
  fastRapidProfiles: [],
  fastInteractionDrilldowns: new Map(),
  serviceTimelineExecutives: [],
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const fmt = new Intl.NumberFormat("es-CL");
const pct = (value) => `${(value * 100).toFixed(value < 0.1 ? 1 : 0).replace(".", ",")}%`;
const PROTOCOL_SUBREASON = "modificacion de preferencias de contacto";
const RAPID_SUBREASONS = new Set([
  "informa saldo cuenta",
  "solicitud de copia de boleta",
  "solicitud de comprobante de pago",
]);

function unique(values) {
  return [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
}

function parseDate(value) {
  const match = String(value).match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  if (!match) return null;
  return new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
}

function groupBy(list, keyFn) {
  const map = new Map();
  for (const item of list) {
    const key = keyFn(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

function countBy(list, keyFn) {
  const map = new Map();
  for (const item of list) {
    const key = keyFn(item);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "es"));
}

function interactionGroups(records) {
  return groupBy(records, (row) => row.interaction);
}

function isManualTicket(value) {
  return String(value ?? "").trim().toUpperCase().startsWith("ST");
}

function isFinalizedInteractionStatus(value) {
  return normalizeHeader(value) === "finalizada";
}

function finalizedInteractionRecords(records) {
  const hasStatusData = records.some((row) => String(row.interactionStatus || "").trim());
  if (!hasStatusData) return records;
  const finalizedInteractions = new Set(records
    .filter((row) => isFinalizedInteractionStatus(row.interactionStatus))
    .map((row) => row.interaction));
  return records.filter((row) => finalizedInteractions.has(row.interaction));
}

function absentInteractionRecords(records) {
  const interactions = new Set([...interactionGroups(records).entries()]
    .filter(([, rows]) => {
      const statuses = unique(rows.map((row) => normalizeHeader(row.interactionStatus)));
      return !statuses.includes("finalizada") && statuses.includes("ausente");
    })
    .map(([interaction]) => interaction));
  return records.filter((row) => interactions.has(row.interaction));
}

function absentInteractionsWithCases(records) {
  const interactions = new Set([...interactionGroups(absentInteractionRecords(records)).entries()]
    .filter(([, rows]) => rows.some((row) => Boolean(row.caseNumber)))
    .map(([interaction]) => interaction));
  return records.filter((row) => interactions.has(row.interaction));
}

function interactionStatusSummary(records) {
  const labels = new Map([
    ["finalizada", "finalizadas"],
    ["ausente", "ausentes"],
    ["cancelada", "canceladas"],
    ["en atencion", "en atención"],
    ["sin estado", "sin estado"],
  ]);
  const order = ["finalizada", "ausente", "cancelada", "en atencion", "sin estado"];
  const counts = new Map();
  for (const rows of interactionGroups(records).values()) {
    const statuses = unique(rows.map((row) => normalizeHeader(row.interactionStatus)));
    const status = statuses.includes("finalizada") ? "finalizada" : statuses[0] || "sin estado";
    counts.set(status, (counts.get(status) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => {
      const aIndex = order.indexOf(a[0]);
      const bIndex = order.indexOf(b[0]);
      return (aIndex < 0 ? order.length : aIndex) - (bIndex < 0 ? order.length : bIndex) || a[0].localeCompare(b[0], "es");
    })
    .map(([status, count]) => ({ status, count, label: labels.get(status) || status }));
}

function serviceTypeForRows(rows) {
  const ticketNumber = rows.map((row) => row.ticketNumber).find(Boolean) || "";
  if (!ticketNumber) return "unclassified";
  return isManualTicket(ticketNumber) ? "manual" : "ticket";
}

function analyzeServiceClassification(records) {
  const counts = { ticket: 0, manual: 0, unclassified: 0, total: 0 };
  for (const rows of interactionGroups(records).values()) {
    counts[serviceTypeForRows(rows)] += 1;
    counts.total += 1;
  }
  return counts;
}

function filterRecordsByServiceType(records, type) {
  if (!type || type === "all") return records;
  const eligible = new Set([...interactionGroups(records).entries()]
    .filter(([, rows]) => serviceTypeForRows(rows) === type)
    .map(([interaction]) => interaction));
  return records.filter((row) => eligible.has(row.interaction));
}

function isProtocolSubreason(value) {
  return normalizeHeader(value) === PROTOCOL_SUBREASON;
}

function normalizeHeader(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function findHeader(headers, matcher) {
  return headers.findIndex((header) => matcher(normalizeHeader(header)));
}

function mapColumns(headers) {
  const normalizedHeaders = headers.map(normalizeHeader);
  const interaction = findHeader(headers, (h) => h === "interaccion: interaccion" || h === "interaccion");
  const caseNumber = findHeader(headers, (h) => h.includes("numero del caso"));
  const assignmentDateTime = findHeader(headers, (h) => h === "fecha asignacion" || h === "interaccion: fecha asignacion" || h === "interaccion:fecha asignacion");
  const statusIndexes = normalizedHeaders.map((header, index) => header === "estado" ? index : -1).filter((index) => index >= 0);
  const legacyInteractionStatus = findHeader(headers, (h) => h.includes("interaccion: estado"));
  const interactionStatus = legacyInteractionStatus >= 0
    ? legacyInteractionStatus
    : statusIndexes.find((index) => index > interaction && index < caseNumber) ?? -1;
  const caseStatus = statusIndexes.find((index) => index > caseNumber)
    ?? statusIndexes.find((index) => index !== interactionStatus)
    ?? -1;
  return {
    office: findHeader(headers, (h) => h.includes("cola/oficina") || h === "oficina"),
    date: assignmentDateTime,
    assignmentDateTime,
    interactionStart: findHeader(headers, (h) => h === "fecha/hora inicio" || h === "interaccion: fecha/hora inicio" || h === "interaccion:fecha/hora inicio"),
    interactionEnd: findHeader(headers, (h) => h === "fecha/hora fin" || h === "interaccion: fecha/hora fin" || h === "interaccion:fecha/hora fin"),
    executive: findHeader(headers, (h) => h === "propietario: nombre completo" || h === "creado por" || h.includes("ejecutivo")),
    ticketNumber: findHeader(headers, (h) => h === "numero de ticket"),
    interaction,
    interactionStatus,
    caseNumber,
    caseStatus,
    reason: findHeader(headers, (h) => h === "motivo"),
    subreason: findHeader(headers, (h) => h === "submotivo"),
    unit: findHeader(headers, (h) => h === "unidad"),
  };
}

function bestHeaderRow(values) {
  let best = { index: -1, score: -1 };
  values.slice(0, 20).forEach((row, index) => {
    const labels = row.map(normalizeHeader);
    const signals = ["interaccion", "numero del caso", "motivo", "submotivo", "oficina"];
    const score = signals.filter((signal) => labels.some((label) => label.includes(signal))).length * 10
      + labels.filter(Boolean).length;
    if (score > best.score) best = { index, score };
  });
  return best.index;
}

function xmlDocument(text, label) {
  const documentNode = new DOMParser().parseFromString(text, "application/xml");
  if (documentNode.querySelector("parsererror")) throw new Error(`El componente ${label} del Excel no es válido.`);
  return documentNode;
}

function nodesByLocalName(parent, name) {
  return [...parent.getElementsByTagNameNS("*", name)];
}

function columnIndex(reference) {
  const letters = String(reference || "A").match(/[A-Z]+/i)?.[0]?.toUpperCase() || "A";
  return [...letters].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

async function readSharedStrings(zip) {
  const entry = zip.file("xl/sharedStrings.xml");
  if (!entry) return [];
  const documentNode = xmlDocument(await entry.async("string"), "sharedStrings");
  return nodesByLocalName(documentNode, "si").map((node) => nodesByLocalName(node, "t").map((textNode) => textNode.textContent || "").join(""));
}

function cellValue(cell, sharedStrings) {
  const type = cell.getAttribute("t") || "";
  if (type === "inlineStr") return nodesByLocalName(cell, "t").map((node) => node.textContent || "").join("");
  const raw = nodesByLocalName(cell, "v")[0]?.textContent ?? "";
  if (type === "s") return sharedStrings[Number(raw)] ?? "";
  if (type === "b") return raw === "1";
  if (type === "str" || type === "e") return raw;
  if (raw === "") return "";
  const numeric = Number(raw);
  return Number.isFinite(numeric) ? numeric : raw;
}

async function worksheetRows(zip, target, sharedStrings) {
  const cleanTarget = target.replace(/^\//, "").replace(/^xl\//, "");
  const entry = zip.file(`xl/${cleanTarget}`);
  if (!entry) return [];
  const documentNode = xmlDocument(await entry.async("string"), "hoja");
  return nodesByLocalName(documentNode, "row").map((rowNode) => {
    const row = [];
    for (const cell of nodesByLocalName(rowNode, "c")) row[columnIndex(cell.getAttribute("r"))] = cellValue(cell, sharedStrings);
    return row;
  });
}

async function parseWorkbookFile(file) {
  if (!globalThis.JSZip) throw new Error("No se pudo iniciar el lector local de Excel.");
  const zip = await globalThis.JSZip.loadAsync(await file.arrayBuffer());
  const workbookEntry = zip.file("xl/workbook.xml");
  const relationshipsEntry = zip.file("xl/_rels/workbook.xml.rels");
  if (!workbookEntry || !relationshipsEntry) throw new Error("El archivo no tiene una estructura Excel .xlsx reconocible.");

  const workbookDocument = xmlDocument(await workbookEntry.async("string"), "libro");
  const relationshipsDocument = xmlDocument(await relationshipsEntry.async("string"), "relaciones");
  const targets = new Map(nodesByLocalName(relationshipsDocument, "Relationship").map((node) => [node.getAttribute("Id"), node.getAttribute("Target")]));
  const sharedStrings = await readSharedStrings(zip);
  const records = [];
  const sheetsUsed = [];

  for (const sheetNode of nodesByLocalName(workbookDocument, "sheet")) {
    const sheetName = sheetNode.getAttribute("name") || "Hoja";
    const relationshipId = sheetNode.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id")
      || sheetNode.getAttribute("r:id");
    const target = targets.get(relationshipId);
    if (!target) continue;
    const values = await worksheetRows(zip, target, sharedStrings);
    const headerRow = bestHeaderRow(values);
    if (headerRow < 0) continue;
    const headers = values[headerRow].map((value) => String(value ?? "").trim());
    const columns = mapColumns(headers);
    if ([columns.office, columns.interaction, columns.caseNumber, columns.reason, columns.subreason].some((index) => index < 0)) continue;

    let added = 0;
    for (const row of values.slice(headerRow + 1)) {
      const text = (index, fallback = "") => index >= 0 ? String(row[index] ?? "").trim() || fallback : fallback;
      const caseNumber = text(columns.caseNumber);
      const record = {
        office: text(columns.office),
        date: text(columns.date),
        assignmentDateTime: text(columns.assignmentDateTime),
        interactionStart: text(columns.interactionStart),
        interactionEnd: text(columns.interactionEnd),
        executive: text(columns.executive, "Sin ejecutivo"),
        ticketNumber: text(columns.ticketNumber),
        interaction: text(columns.interaction),
        interactionStatus: text(columns.interactionStatus),
        caseNumber,
        caseStatus: text(columns.caseStatus),
        reason: caseNumber ? text(columns.reason, "Sin motivo") : "",
        subreason: caseNumber ? text(columns.subreason, "Sin submotivo") : "",
        unit: text(columns.unit),
      };
      if (!record.office || !record.interaction) continue;
      records.push(record);
      added += 1;
    }
    if (added) sheetsUsed.push(sheetName);
  }

  if (!records.length) throw new Error("No se encontraron las columnas Oficina, Interacción, Número del caso, Motivo y Submotivo.");
  return { records, metadata: { fileName: file.name, rows: records.length, sheets: sheetsUsed } };
}

function analyze(records) {
  const interactions = interactionGroups(records);
  const caseIds = new Set(records.map((row) => row.caseNumber).filter(Boolean));
  const interactionProfiles = [...interactions.entries()].map(([id, rows]) => {
    const caseRows = rows.filter((row) => row.caseNumber);
    const rawSubreasons = unique(caseRows.map((row) => row.subreason));
    const hasOtherRequirement = rawSubreasons.some((subreason) => !isProtocolSubreason(subreason));
    const demandRows = hasOtherRequirement ? caseRows.filter((row) => !isProtocolSubreason(row.subreason)) : caseRows;
    const subreasons = unique(demandRows.map((row) => row.subreason));
    return { id, rows, demandRows, subreasons, executives: unique(rows.map((row) => row.executive)) };
  });

  const subreasonMap = new Map();
  for (const profile of interactionProfiles) {
    for (const subreason of profile.subreasons) {
      if (!subreasonMap.has(subreason)) subreasonMap.set(subreason, { interactions: new Set(), cases: new Set(), executives: new Set(), reasons: new Map() });
      const target = subreasonMap.get(subreason);
      target.interactions.add(profile.id);
      for (const row of profile.demandRows.filter((item) => item.subreason === subreason)) {
        if (row.caseNumber) target.cases.add(row.caseNumber);
        target.executives.add(row.executive);
        target.reasons.set(row.reason, (target.reasons.get(row.reason) || 0) + 1);
      }
    }
  }

  const subreasons = [...subreasonMap.entries()].map(([name, value]) => ({
    name,
    interactions: value.interactions.size,
    cases: value.cases.size,
    executives: value.executives.size,
    reason: [...value.reasons.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "—",
  })).sort((a, b) => b.interactions - a.interactions || b.cases - a.cases || a.name.localeCompare(b.name, "es"));

  const demandRecords = interactionProfiles.flatMap((profile) => profile.demandRows);
  const reasons = countBy(demandRecords, (row) => row.reason);
  const patterns = countBy(interactionProfiles.filter((profile) => profile.subreasons.length), (profile) => profile.subreasons.join("|||"));
  const pairs = new Map();
  for (const profile of interactionProfiles) {
    for (let i = 0; i < profile.subreasons.length; i += 1) {
      for (let j = i + 1; j < profile.subreasons.length; j += 1) {
        const key = [profile.subreasons[i], profile.subreasons[j]].sort((a, b) => a.localeCompare(b, "es")).join("|||");
        pairs.set(key, (pairs.get(key) || 0) + 1);
      }
    }
  }
  const pairRanking = [...pairs.entries()].map(([key, count]) => ({ names: key.split("|||"), count })).sort((a, b) => b.count - a.count).slice(0, 10);
  const depth = countBy(interactionProfiles, (profile) => String(profile.subreasons.length)).sort((a, b) => Number(a.name) - Number(b.name));
  const multiple = interactionProfiles.filter((profile) => profile.subreasons.length > 1).length;

  return {
    interactions: interactions.size,
    cases: caseIds.size,
    subreasons,
    reasons,
    patterns,
    pairs: pairRanking,
    depth,
    multiple,
    records,
    demandCases: new Set(demandRecords.map((row) => row.caseNumber).filter(Boolean)).size,
  };
}

function demandProfile(rows) {
  const caseRows = rows.filter((row) => row.caseNumber);
  const rawSubreasons = unique(caseRows.map((row) => row.subreason));
  const hasOtherRequirement = rawSubreasons.some((subreason) => !isProtocolSubreason(subreason));
  const demandRows = hasOtherRequirement ? caseRows.filter((row) => !isProtocolSubreason(row.subreason)) : caseRows;
  return { demandRows, subreasons: unique(demandRows.map((row) => row.subreason)) };
}

function analyzeSelectedRequirement(records, selected) {
  const allGroups = interactionGroups(records);
  const profiles = [...allGroups.entries()].map(([id, rows]) => ({ id, rows, ...demandProfile(rows) }));
  const selectedProfiles = profiles.filter((profile) => profile.subreasons.includes(selected));
  const total = selectedProfiles.length;
  const exclusive = selectedProfiles.filter((profile) => profile.subreasons.length === 1).length;
  const selectedCases = new Set(selectedProfiles.flatMap((profile) => profile.demandRows.filter((row) => row.subreason === selected).map((row) => row.caseNumber).filter(Boolean))).size;

  const baselineCounts = new Map();
  for (const profile of profiles) {
    for (const subreason of profile.subreasons) baselineCounts.set(subreason, (baselineCounts.get(subreason) || 0) + 1);
  }

  const companionCounts = new Map();
  const relatedReasonCounts = new Map();
  const exclusiveExecutiveCounts = new Map();
  const combinationMap = new Map();
  for (const profile of selectedProfiles) {
    const companions = profile.subreasons.filter((name) => name !== selected);
    for (const companion of companions) {
      companionCounts.set(companion, (companionCounts.get(companion) || 0) + 1);
    }
    const relatedReasonsInInteraction = unique(profile.demandRows.filter((row) => row.subreason !== selected).map((row) => row.reason));
    for (const reason of relatedReasonsInInteraction) relatedReasonCounts.set(reason, (relatedReasonCounts.get(reason) || 0) + 1);
    const profileExecutives = unique(profile.rows.map((row) => row.executive));
    if (!companions.length) {
      for (const executive of profileExecutives) exclusiveExecutiveCounts.set(executive, (exclusiveExecutiveCounts.get(executive) || 0) + 1);
    } else {
      const combinationKey = companions.join("|||");
      if (!combinationMap.has(combinationKey)) combinationMap.set(combinationKey, { companions, count: 0, executives: new Map() });
      const combination = combinationMap.get(combinationKey);
      combination.count += 1;
      for (const executive of profileExecutives) combination.executives.set(executive, (combination.executives.get(executive) || 0) + 1);
    }
  }

  const associations = [...companionCounts.entries()].map(([name, count]) => {
    const conditional = count / Math.max(total, 1);
    const baseline = (baselineCounts.get(name) || 0) / Math.max(profiles.length, 1);
    return { name, count, conditional, affinity: baseline ? conditional / baseline : 0 };
  }).sort((a, b) => b.count - a.count || b.affinity - a.affinity);

  const toRanking = (map) => [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "es"));
  const combinations = [...combinationMap.values()].map((combination) => {
    const executives = toRanking(combination.executives);
    return {
      companions: combination.companions,
      count: combination.count,
      executives,
      leadingExecutive: executives[0]?.name || "Sin ejecutivo",
      leadingCount: executives[0]?.count || 0,
    };
  }).sort((a, b) => b.count - a.count || a.companions.join(" ").localeCompare(b.companions.join(" "), "es"));
  return {
    selected,
    total,
    exclusive,
    shared: total - exclusive,
    cases: selectedCases,
    share: total / Math.max(profiles.length, 1),
    associations,
    relatedReasons: toRanking(relatedReasonCounts),
    exclusiveExecutives: toRanking(exclusiveExecutiveCounts),
    combinations,
  };
}

function completeInteractionRecordsForCurrentFilters(includeAllStatuses = false) {
  const office = $("#officeSelect").value;
  const executive = $("#executiveSelect").value;
  const reason = $("#reasonSelect").value;
  let records = state.allRecords.filter((row) => row.office === office && (!executive || row.executive === executive));
  if (reason) {
    const eligibleInteractions = new Set(records.filter((row) => row.reason === reason).map((row) => row.interaction));
    records = records.filter((row) => eligibleInteractions.has(row.interaction));
  }
  return includeAllStatuses ? records : finalizedInteractionRecords(records);
}

function analyzeRapidAttention(records) {
  const profiles = [...interactionGroups(records).entries()].map(([id, rows]) => ({
    id,
    rows,
    executives: unique(rows.map((row) => row.executive)),
    ...demandProfile(rows),
  }));
  const rapidProfiles = profiles.filter((profile) => profile.subreasons.length > 0 && profile.subreasons.every((name) => RAPID_SUBREASONS.has(normalizeHeader(name))));
  const executiveMap = new Map();
  for (const profile of profiles) {
    for (const executive of profile.executives) {
      if (!executiveMap.has(executive)) executiveMap.set(executive, { name: executive, total: 0, rapid: 0 });
      executiveMap.get(executive).total += 1;
    }
  }
  for (const profile of rapidProfiles) {
    for (const executive of profile.executives) executiveMap.get(executive).rapid += 1;
  }
  const executives = [...executiveMap.values()].filter((item) => item.rapid > 0).map((item) => ({ ...item, other: item.total - item.rapid })).sort((a, b) => b.rapid - a.rapid || a.name.localeCompare(b.name, "es"));
  const combinations = countBy(rapidProfiles, (profile) => profile.subreasons.join("|||"));
  const lead = executives[0] || { name: "Sin datos", rapid: 0 };
  return {
    total: rapidProfiles.length,
    share: rapidProfiles.length / Math.max(profiles.length, 1),
    lead,
    outsideLead: rapidProfiles.length - lead.rapid,
    executives,
    combinations,
    rapidProfiles,
  };
}

function parseTimeMinutes(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const clock = text.match(/(?:^|[T\s])(\d{1,2}):(\d{2})(?::\d{2})?/);
  if (clock) {
    const hours = Number(clock[1]);
    const minutes = Number(clock[2]);
    if (hours >= 0 && hours < 24 && minutes >= 0 && minutes < 60) return hours * 60 + minutes;
  }
  const numeric = Number(text.replace(",", "."));
  if (Number.isFinite(numeric) && numeric >= 0) {
    const fraction = numeric - Math.floor(numeric);
    if (fraction > 0) return Math.round(fraction * 1440) % 1440;
  }
  return null;
}

function parseDateTimeValue(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const numeric = Number(text.replace(",", "."));
  if (Number.isFinite(numeric) && numeric > 1) {
    const excelEpoch = Date.UTC(1899, 11, 30);
    const excelDate = new Date(excelEpoch + numeric * 86400000);
    return new Date(
      excelDate.getUTCFullYear(), excelDate.getUTCMonth(), excelDate.getUTCDate(),
      excelDate.getUTCHours(), excelDate.getUTCMinutes(), excelDate.getUTCSeconds(),
    );
  }
  const localMatch = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:\s+|T)(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (localMatch) {
    const date = new Date(
      Number(localMatch[3]), Number(localMatch[2]) - 1, Number(localMatch[1]),
      Number(localMatch[4]), Number(localMatch[5]), Number(localMatch[6] || 0),
    );
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function excludeShortManualTests(records) {
  const excludedInteractions = new Set();
  for (const [interaction, rows] of interactionGroups(records).entries()) {
    if (serviceTypeForRows(rows) !== "manual") continue;
    const start = rows.map((row) => parseDateTimeValue(row.interactionStart)).find(Boolean) || null;
    const end = rows.map((row) => parseDateTimeValue(row.interactionEnd)).find(Boolean) || null;
    if (!start || !end || end < start) continue;
    if (end - start < 60000) excludedInteractions.add(interaction);
  }
  return {
    records: records.filter((row) => !excludedInteractions.has(row.interaction)),
    excludedInteractions: excludedInteractions.size,
  };
}

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function metricStats(values) {
  if (!values.length) return { count: 0, average: null, median: null, min: null, max: null };
  return {
    count: values.length,
    average: values.reduce((sum, value) => sum + value, 0) / values.length,
    median: median(values),
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

function formatDuration(minutes) {
  if (minutes === null || !Number.isFinite(minutes)) return "—";
  if (minutes < 60) return `${minutes.toFixed(minutes < 10 ? 1 : 0).replace(".", ",")} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = Math.round(minutes % 60);
  return `${hours} h ${remainder} min`;
}

function analyzeServiceTimes(records, scheduleRecords = records) {
  const selectedInteractions = new Set(interactionGroups(records).keys());
  const profiles = [...interactionGroups(records).entries()].map(([id, rows]) => {
    const start = rows.map((row) => parseDateTimeValue(row.interactionStart)).find(Boolean) || null;
    const end = rows.map((row) => parseDateTimeValue(row.interactionEnd)).find(Boolean) || null;
    const ticketNumber = rows.map((row) => row.ticketNumber).find(Boolean) || "";
    return { id, executive: rows[0]?.executive || "Sin ejecutivo", start, end, ticketNumber, manual: isManualTicket(ticketNumber) };
  });
  const missingStart = profiles.filter((profile) => !profile.start).length;
  const missingEnd = profiles.filter((profile) => !profile.end).length;
  const complete = profiles.filter((profile) => profile.start && profile.end);
  const invalidDuration = complete.filter((profile) => profile.end < profile.start);
  const valid = complete.filter((profile) => profile.end >= profile.start);
  const durations = valid.map((profile) => (profile.end - profile.start) / 60000);

  const gapValues = [];
  let overlaps = 0;
  const scheduleProfiles = [...interactionGroups(scheduleRecords).entries()].map(([id, rows]) => {
    const start = rows.map((row) => parseDateTimeValue(row.interactionStart)).find(Boolean) || null;
    const end = rows.map((row) => parseDateTimeValue(row.interactionEnd)).find(Boolean) || null;
    return { id, executive: rows[0]?.executive || "Sin ejecutivo", start, end };
  }).filter((profile) => profile.start && profile.end && profile.end >= profile.start);
  const schedules = groupBy(scheduleProfiles, (profile) => `${profile.executive}|||${dateKey(profile.start)}`);
  for (const schedule of schedules.values()) {
    schedule.sort((a, b) => a.start - b.start);
    for (let index = 0; index < schedule.length - 1; index += 1) {
      const current = schedule[index];
      const next = schedule[index + 1];
      if (!selectedInteractions.has(current.id) || !selectedInteractions.has(next.id)) continue;
      if (dateKey(current.end) !== dateKey(next.start)) continue;
      const gap = (next.start - current.end) / 60000;
      if (gap < 0) overlaps += 1;
      else gapValues.push(gap);
    }
  }
  return {
    total: profiles.length,
    validCount: valid.length,
    missingStart,
    missingEnd,
    invalidDuration: invalidDuration.length,
    overlaps,
    durations,
    gaps: gapValues,
    durationStats: metricStats(durations),
    gapStats: metricStats(gapValues),
  };
}

function analyzeServiceTimesByExecutive(records, scheduleRecords = records, absentRecords = []) {
  return unique([...records, ...absentRecords].map((row) => row.executive)).map((executive) => {
    const executiveRecords = records.filter((row) => row.executive === executive);
    const executiveScheduleRecords = scheduleRecords.filter((row) => row.executive === executive);
    const executiveAbsentRecords = absentRecords.filter((row) => row.executive === executive);
    const ticketRecords = filterRecordsByServiceType(executiveRecords, "ticket");
    const manualRecords = filterRecordsByServiceType(executiveRecords, "manual");
    const result = analyzeServiceTimes(executiveRecords, executiveScheduleRecords);
    const ticketResult = analyzeServiceTimes(ticketRecords, executiveScheduleRecords);
    const manualResult = analyzeServiceTimes(manualRecords, executiveScheduleRecords);
    const classifiedTotal = ticketResult.total + manualResult.total;
    const withoutCases = [...interactionGroups(executiveRecords).values()].filter((rows) => !rows.some((row) => Boolean(row.caseNumber))).length;
    const absentTotal = interactionGroups(executiveAbsentRecords).size;
    const absentWithCases = interactionGroups(absentInteractionsWithCases(executiveAbsentRecords)).size;
    return {
      executive,
      validCount: result.validCount,
      durationAverage: result.durationStats.average,
      ticketCount: ticketResult.total,
      manualCount: manualResult.total,
      withoutCases,
      absentTotal,
      absentWithCases,
      manualShare: manualResult.total / Math.max(classifiedTotal, 1),
      ticketDurationAverage: ticketResult.durationStats.average,
      manualDurationAverage: manualResult.durationStats.average,
      anomalies: result.invalidDuration + result.overlaps,
      incomplete: result.total - result.validCount - result.invalidDuration,
    };
  }).sort((a, b) => b.validCount - a.validCount || a.executive.localeCompare(b.executive, "es"));
}

function queueProfiles(records) {
  return [...interactionGroups(records).entries()].map(([id, rows]) => {
    const assigned = rows.map((row) => parseDateTimeValue(row.assignmentDateTime)).find(Boolean) || null;
    const started = rows.map((row) => parseDateTimeValue(row.interactionStart)).find(Boolean) || null;
    const ticketNumber = rows.map((row) => row.ticketNumber).find(Boolean) || "";
    return { id, assigned, started, ticketNumber };
  }).filter((profile) => !isManualTicket(profile.ticketNumber) && profile.assigned && profile.started && profile.started >= profile.assigned);
}

function queueMetricsForInterval(intervalStart, intervalEnd, profiles) {
  const waitingAt = (time, includeStartsAtTime = false) => profiles.filter((profile) => (
    profile.assigned <= time && (includeStartsAtTime ? profile.started >= time : profile.started > time)
  )).length;
  let waiting = waitingAt(intervalStart);
  let maximum = waiting;
  const events = new Map();
  const addEvent = (time, delta) => events.set(time, (events.get(time) || 0) + delta);
  for (const profile of profiles) {
    const assignedTime = profile.assigned.getTime();
    const startedTime = profile.started.getTime();
    if (assignedTime > intervalStart.getTime() && assignedTime < intervalEnd.getTime()) addEvent(assignedTime, 1);
    if (startedTime > intervalStart.getTime() && startedTime < intervalEnd.getTime()) addEvent(startedTime, -1);
  }
  for (const [, delta] of [...events.entries()].sort((a, b) => a[0] - b[0])) {
    waiting = Math.max(0, waiting + delta);
    maximum = Math.max(maximum, waiting);
  }
  const beforeNextCall = waitingAt(intervalEnd, true);
  return {
    atStart: waitingAt(intervalStart),
    maximum: Math.max(maximum, beforeNextCall),
  };
}

function serviceTimelineByExecutive(records, officeQueueRecords = records, scheduleRecords = records) {
  const officeQueueProfiles = queueProfiles(officeQueueRecords);
  const selectedInteractions = new Set(interactionGroups(records).keys());
  const profiles = [...interactionGroups(scheduleRecords).entries()].map(([id, rows]) => {
    const start = rows.map((row) => parseDateTimeValue(row.interactionStart)).find(Boolean) || null;
    const end = rows.map((row) => parseDateTimeValue(row.interactionEnd)).find(Boolean) || null;
    const ticketNumber = rows.map((row) => row.ticketNumber).find(Boolean) || "";
    const hasCases = rows.some((row) => Boolean(row.caseNumber));
    const statuses = unique(rows.map((row) => normalizeHeader(row.interactionStatus)));
    const absent = !statuses.includes("finalizada") && statuses.includes("ausente");
    const absentWithCases = absent && hasCases;
    return { id, executive: rows[0]?.executive || "Sin ejecutivo", start, end, ticketNumber, manual: isManualTicket(ticketNumber), hasCases, absent, absentWithCases };
  }).filter((profile) => profile.start && profile.end && profile.end >= profile.start);

  return [...groupBy(profiles, (profile) => profile.executive).entries()].map(([executive, items]) => {
    items.sort((a, b) => a.start - b.start);
    const points = items.map((item, index) => {
      const previous = items[index - 1];
      const next = items[index + 1];
      const firstOfDay = !previous || dateKey(previous.start) !== dateKey(item.start);
      const openingTime = firstOfDay
        ? new Date(item.start.getFullYear(), item.start.getMonth(), item.start.getDate(), 8, 30, 0, 0)
        : null;
      const rawOpeningGap = openingTime ? (item.start - openingTime) / 60000 : null;
      const selectedPair = next && selectedInteractions.has(item.id) && selectedInteractions.has(next.id);
      const sameDay = selectedPair && dateKey(item.start) === dateKey(next.start) && dateKey(item.end) === dateKey(next.start);
      const rawGap = sameDay ? (next.start - item.end) / 60000 : null;
      return {
        interaction: item.id,
        ticketNumber: item.ticketNumber,
        manual: item.manual,
        hasCases: item.hasCases,
        absent: item.absent,
        absentWithCases: item.absentWithCases,
        start: item.start,
        end: item.end,
        duration: (item.end - item.start) / 60000,
        gap: rawGap !== null && rawGap >= 0 ? rawGap : null,
        overlap: rawGap !== null && rawGap < 0,
        day: dateKey(item.start),
        openingGap: rawOpeningGap !== null && rawOpeningGap >= 0 ? rawOpeningGap : null,
        openingQueue: rawOpeningGap !== null && rawOpeningGap >= 0 ? queueMetricsForInterval(openingTime, item.start, officeQueueProfiles) : null,
        queue: rawGap !== null && rawGap >= 0 ? queueMetricsForInterval(item.end, next.start, officeQueueProfiles) : null,
      };
    }).filter((point) => selectedInteractions.has(point.interaction));
    return { executive, points };
  }).filter((timeline) => timeline.points.length > 0)
    .sort((a, b) => b.points.length - a.points.length || a.executive.localeCompare(b.executive, "es"));
}

function clockLabel(date) {
  return date.toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function shortDateLabel(date) {
  return date.toLocaleDateString("es-CL", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function svgNode(name, attributes = {}) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function drawExecutiveTimeline(container, timeline) {
  container.innerHTML = "";
  const points = timeline.points;
  if (!points.length) {
    container.innerHTML = `<div class="empty">No existen interacciones con inicio y término válidos.</div>`;
    return;
  }
  const margin = { top: 42, right: 28, bottom: 68, left: 62 };
  const barWidth = 22;
  const minuteWidth = 6;
  const minimumSpacing = 10;
  const daySpacing = 52;
  const positions = [];
  const openingAnchors = [];
  let cursor = margin.left + 10;
  points.forEach((point, index) => {
    if (index === 0) {
      openingAnchors[index] = cursor;
      if (point.openingGap !== null) cursor += point.openingGap * minuteWidth;
    } else {
      const previous = points[index - 1];
      if (previous.day === point.day) {
        const proportionalGap = previous.gap !== null ? previous.gap * minuteWidth : 0;
        cursor = positions[index - 1] + barWidth + minimumSpacing + proportionalGap;
      } else {
        cursor = positions[index - 1] + barWidth + daySpacing;
        openingAnchors[index] = cursor;
        if (point.openingGap !== null) cursor += point.openingGap * minuteWidth;
      }
    }
    positions.push(cursor);
  });
  const visibleWidth = Math.max(container.clientWidth || 720, 320);
  const width = Math.max(visibleWidth, (positions.at(-1) || margin.left) + barWidth + margin.right);
  const height = 370;
  const innerHeight = height - margin.top - margin.bottom;
  const maxValue = Math.max(...points.map((point) => point.duration), 1);
  const axisMaximum = Math.max(5, Math.ceil(maxValue / 5) * 5);
  const svg = svgNode("svg", { viewBox: `0 0 ${width} ${height}`, width, height, role: "img", "aria-label": `Secuencia de atenciones de ${timeline.executive}` });
  const manualPatternId = `manual-pattern-${Math.random().toString(36).slice(2)}`;
  const definitions = svgNode("defs");
  const manualPattern = svgNode("pattern", { id: manualPatternId, width: 8, height: 8, patternUnits: "userSpaceOnUse" });
  manualPattern.append(
    svgNode("rect", { class: "manual-pattern-bg", width: 8, height: 8 }),
    svgNode("path", { class: "manual-pattern-line", d: "M-2 2 L2 -2 M0 8 L8 0 M6 10 L10 6" }),
  );
  definitions.append(manualPattern);
  svg.append(definitions);
  svg.append(svgNode("rect", { class: "timeline-frame", x: margin.left, y: margin.top, width: width - margin.left - margin.right, height: innerHeight }));

  const tickCount = 5;
  for (let index = 0; index <= tickCount; index += 1) {
    const value = axisMaximum * index / tickCount;
    const y = margin.top + innerHeight - value / axisMaximum * innerHeight;
    svg.append(svgNode("line", { class: "timeline-grid-line", x1: margin.left, x2: width - margin.right, y1: y, y2: y }));
    const label = svgNode("text", { class: "timeline-axis-label", x: margin.left - 10, y: y + 4, "text-anchor": "end" });
    label.textContent = Number.isInteger(value) ? value : value.toFixed(1).replace(".", ",");
    svg.append(label);
  }

  let previousDay = "";
  points.forEach((point, index) => {
    const barX = positions[index];
    const center = barX + barWidth / 2;
    if (point.day !== previousDay) {
      if (index > 0) {
        const separatorX = (openingAnchors[index] ?? barX) - daySpacing / 2;
        svg.append(svgNode("line", { class: "timeline-day-separator", x1: separatorX, x2: separatorX, y1: margin.top, y2: margin.top + innerHeight }));
      }
      const dayLabel = svgNode("text", { class: "timeline-day-label", x: center, y: 22, "text-anchor": "middle" });
      dayLabel.textContent = shortDateLabel(point.start);
      svg.append(dayLabel);
      previousDay = point.day;
    }
    const barHeight = point.duration / axisMaximum * innerHeight;
    const barY = margin.top + innerHeight - barHeight;
    const barStyle = point.absent
      ? "fill:#9aa3a7"
      : point.manual ? `fill:url(#${manualPatternId})` : "";
    const rect = svgNode("rect", {
      class: `timeline-duration-bar${point.manual ? " timeline-duration-manual" : ""}${!point.hasCases && !point.absent ? " timeline-duration-no-case" : ""}${point.absent ? " timeline-duration-absent" : ""}${point.absentWithCases ? " timeline-duration-absent-with-cases" : ""}`,
      x: barX,
      y: barY,
      width: barWidth,
      height: Math.max(barHeight, 1),
      ...(barStyle ? { style: barStyle } : {}),
    });
    const barTitle = svgNode("title");
    const typeLabel = point.absent ? "Interacción ausente" : point.manual ? "Interacción manual ST" : "Atención con ticket";
    const ticketLabel = point.ticketNumber ? ` · Ticket ${point.ticketNumber}` : "";
    const caseWarning = point.absentWithCases
      ? " · ADVERTENCIA: interacción Ausente con casos asociados"
      : point.hasCases ? "" : " · ADVERTENCIA: sin casos asociados";
    barTitle.textContent = `${typeLabel}${ticketLabel} · Interacción ${point.interaction}${caseWarning} · ${clockLabel(point.start)}–${clockLabel(point.end)} · Duración: ${formatDuration(point.duration)}`;
    rect.append(barTitle);
    svg.append(rect);
    const valueLabel = svgNode("text", { class: "timeline-value-label", x: center, y: Math.max(barY - 5, margin.top - 4), "text-anchor": "middle" });
    valueLabel.textContent = Number.isInteger(point.duration) ? point.duration : point.duration.toFixed(1).replace(".", ",");
    svg.append(valueLabel);

    if (point.openingGap !== null && openingAnchors[index] !== undefined) {
      const openingX = openingAnchors[index];
      const openingLabel = svgNode("text", { class: "timeline-opening-label", x: openingX, y: margin.top + innerHeight + 45, "text-anchor": "middle" });
      openingLabel.textContent = "08:30";
      svg.append(openingLabel);
      if (point.openingGap >= 2) {
        const connectorClearance = 5;
        const lineStart = openingX;
        const lineEnd = barX - connectorClearance;
        const lineY = margin.top + innerHeight - 4;
        const connectorClass = point.openingGap < 3 ? "timeline-gap-caution" : "timeline-gap-alert";
        const connector = svgNode("line", { class: connectorClass, x1: lineStart, x2: lineEnd, y1: lineY, y2: lineY });
        svg.append(connector);
        const connectorHit = svgNode("line", { class: "timeline-gap-hit", x1: lineStart, x2: lineEnd, y1: lineY, y2: lineY, tabindex: "0", role: "button", "aria-label": `Ver información del intervalo inicial de ${formatDuration(point.openingGap)}` });
        const queue = point.openingQueue;
        const tooltipHtml = `<strong>Intervalo inicial de ${formatDuration(point.openingGap)}</strong>
          <div><span>Apertura teórica</span><b>08:30</b></div>
          <div><span>Primer llamado registrado</span><b>${clockLabel(point.start)}</b></div>
          <div><span>Números en espera a las 08:30</span><b>${queue ? fmt.format(queue.atStart) : "—"}</b></div>
          <div><span>Máximo en espera hasta el primer llamado</span><b>${queue ? fmt.format(queue.maximum) : "—"}</b></div>`;
        const placeOpeningTooltip = (event) => {
          const tooltip = container.querySelector(".timeline-hover-tooltip");
          if (!tooltip) return;
          tooltip.innerHTML = tooltipHtml;
          tooltip.hidden = false;
          const bounds = container.getBoundingClientRect();
          const pointerX = Number.isFinite(event.clientX) ? event.clientX - bounds.left : lineStart + (lineEnd - lineStart) / 2;
          const pointerY = Number.isFinite(event.clientY) ? event.clientY - bounds.top : lineY;
          const left = Math.min(Math.max(8, pointerX + 12), Math.max(8, bounds.width - tooltip.offsetWidth - 8));
          const preferredTop = pointerY - tooltip.offsetHeight - 12;
          tooltip.style.left = `${left}px`;
          tooltip.style.top = `${preferredTop >= 8 ? preferredTop : pointerY + 14}px`;
        };
        const hideOpeningTooltip = () => {
          const tooltip = container.querySelector(".timeline-hover-tooltip");
          if (tooltip) tooltip.hidden = true;
        };
        connectorHit.addEventListener("pointerenter", placeOpeningTooltip);
        connectorHit.addEventListener("pointermove", placeOpeningTooltip);
        connectorHit.addEventListener("pointerleave", hideOpeningTooltip);
        connectorHit.addEventListener("focus", placeOpeningTooltip);
        connectorHit.addEventListener("blur", hideOpeningTooltip);
        svg.append(connectorHit);
        if (point.openingGap >= 3) {
          const openingGapLabel = svgNode("text", { class: "timeline-gap-label", x: lineStart + (lineEnd - lineStart) / 2, y: lineY - 9, "text-anchor": "middle" });
          openingGapLabel.textContent = `${point.openingGap.toFixed(point.openingGap < 10 && !Number.isInteger(point.openingGap) ? 1 : 0).replace(".", ",")} min`;
          svg.append(openingGapLabel);
        }
      }
    }

    const next = points[index + 1];
    if (next && point.day === next.day && point.gap !== null && point.gap >= 2) {
      const connectorClearance = 5;
      const lineStart = barX + barWidth + connectorClearance;
      const lineEnd = positions[index + 1] - connectorClearance;
      const lineY = margin.top + innerHeight - 4;
      const connectorClass = point.gap < 3 ? "timeline-gap-caution" : "timeline-gap-alert";
      const connector = svgNode("line", { class: connectorClass, x1: lineStart, x2: lineEnd, y1: lineY, y2: lineY });
      svg.append(connector);
      const connectorHit = svgNode("line", { class: "timeline-gap-hit", x1: lineStart, x2: lineEnd, y1: lineY, y2: lineY, tabindex: "0", role: "button", "aria-label": `Ver información del intervalo de ${formatDuration(point.gap)}` });
      const queue = point.queue;
      const tooltipHtml = `<strong>Intervalo de ${formatDuration(point.gap)}</strong>
        <div><span>Números en espera al comenzar el intervalo</span><b>${queue ? fmt.format(queue.atStart) : "—"}</b></div>
        <div><span>Máximo de números en espera hasta el siguiente llamado</span><b>${queue ? fmt.format(queue.maximum) : "—"}</b></div>
        <small>Cola conocida según los tickets de la oficina presentes en el archivo; las interacciones manuales ST están excluidas.</small>`;
      const placeTooltip = (event) => {
        const tooltip = container.querySelector(".timeline-hover-tooltip");
        if (!tooltip) return;
        tooltip.innerHTML = tooltipHtml;
        tooltip.hidden = false;
        const bounds = container.getBoundingClientRect();
        const pointerX = Number.isFinite(event.clientX) ? event.clientX - bounds.left : lineStart + (lineEnd - lineStart) / 2;
        const pointerY = Number.isFinite(event.clientY) ? event.clientY - bounds.top : lineY;
        const left = Math.min(Math.max(8, pointerX + 12), Math.max(8, bounds.width - tooltip.offsetWidth - 8));
        const preferredTop = pointerY - tooltip.offsetHeight - 12;
        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${preferredTop >= 8 ? preferredTop : pointerY + 14}px`;
      };
      const hideTooltip = () => {
        const tooltip = container.querySelector(".timeline-hover-tooltip");
        if (tooltip) tooltip.hidden = true;
      };
      connectorHit.addEventListener("pointerenter", placeTooltip);
      connectorHit.addEventListener("pointermove", placeTooltip);
      connectorHit.addEventListener("pointerleave", hideTooltip);
      connectorHit.addEventListener("focus", placeTooltip);
      connectorHit.addEventListener("blur", hideTooltip);
      svg.append(connectorHit);
      if (point.gap >= 3) {
        const gapLabel = svgNode("text", { class: "timeline-gap-label", x: lineStart + (lineEnd - lineStart) / 2, y: lineY - 9, "text-anchor": "middle" });
        gapLabel.textContent = `${point.gap.toFixed(point.gap < 10 && !Number.isInteger(point.gap) ? 1 : 0).replace(".", ",")} min`;
        svg.append(gapLabel);
      }
    }
    const timeLabel = svgNode("text", { class: "timeline-time-label", x: center, y: margin.top + innerHeight + 25, "text-anchor": "middle" });
    timeLabel.textContent = clockLabel(point.start);
    svg.append(timeLabel);
  });

  const yTitle = svgNode("text", { class: "timeline-axis-title", transform: `translate(17 ${margin.top + innerHeight / 2}) rotate(-90)`, "text-anchor": "middle" });
  yTitle.textContent = "Tiempo (minutos)";
  const xTitle = svgNode("text", { class: "timeline-axis-title", x: margin.left + (width - margin.left - margin.right) / 2, y: height - 7, "text-anchor": "middle" });
  xTitle.textContent = "Secuencia cronológica · distancia horizontal proporcional al intervalo";
  svg.append(yTitle, xTitle);
  container.append(svg);
  const tooltip = document.createElement("div");
  tooltip.className = "timeline-hover-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;
  container.append(tooltip);
}

function renderExecutiveTimelines(records, officeQueueRecords, scheduleRecords = records, analyticalRecords = records, analyticalScheduleRecords = analyticalRecords) {
  const timelines = serviceTimelineByExecutive(records, officeQueueRecords, scheduleRecords);
  state.serviceTimelineExecutives = timelines;
  $("#executiveTimelineList").innerHTML = timelines.map((timeline, index) => {
    const executiveDisplayRecords = records.filter((row) => row.executive === timeline.executive);
    const executiveAnalyticalRecords = analyticalRecords.filter((row) => row.executive === timeline.executive);
    const executiveAnalyticalSchedule = analyticalScheduleRecords.filter((row) => row.executive === timeline.executive);
    const analyticalResult = analyzeServiceTimes(executiveAnalyticalRecords, executiveAnalyticalSchedule);
    const durations = analyticalResult.durations;
    const gaps = analyticalResult.gaps;
    const durationStats = metricStats(durations);
    const gapStats = metricStats(gaps);
    const highlightedGaps = gaps.filter((value) => value >= 3);
    const totalGap = gaps.reduce((sum, value) => sum + value, 0);
    const absentTotal = timeline.points.filter((point) => point.absent).length;
    const absentWithCases = timeline.points.filter((point) => point.absentWithCases).length;
    const finalizedWithoutCases = [...interactionGroups(finalizedInteractionRecords(executiveDisplayRecords)).values()]
      .filter((rows) => !rows.some((row) => Boolean(row.caseNumber))).length;
    const absentWithCasesDetected = interactionGroups(absentInteractionsWithCases(executiveDisplayRecords)).size;
    const longAbsentWithoutCases = timeline.points.filter((point) => point.absent && !point.hasCases && point.duration > 1).length;
    const warningBadges = [
      finalizedWithoutCases ? `<span class="executive-warning-badge" title="Interacciones finalizadas sin casos asociados"><b aria-hidden="true">⚠</b>${fmt.format(finalizedWithoutCases)} finalizadas sin casos</span>` : "",
      absentWithCasesDetected ? `<span class="executive-warning-badge" title="Interacciones ausentes que tienen casos asociados"><b aria-hidden="true">⚠</b>${fmt.format(absentWithCasesDetected)} ausentes con casos</span>` : "",
      longAbsentWithoutCases ? `<span class="executive-warning-badge" title="Interacciones ausentes sin casos cuya duración supera un minuto"><b aria-hidden="true">⚠</b>${fmt.format(longAbsentWithoutCases)} ausentes sin casos sobre 1 min</span>` : "",
    ].filter(Boolean).join("");
    return `<details class="executive-timeline-item" data-timeline-index="${index}" ${index === 0 ? "open" : ""}>
      <summary><span>${escapeHtml(timeline.executive)}</span><small><span class="executive-summary-count">${fmt.format(timeline.points.length)} interacciones graficables${absentTotal ? ` · ${fmt.format(absentTotal)} ausentes` : ""}${absentWithCases ? ` (${fmt.format(absentWithCases)} con casos)` : ""}</span>${warningBadges}</small></summary>
      <div class="timeline-legend executive-timeline-legend" aria-label="Leyenda del gráfico de ${escapeHtml(timeline.executive)}">
        <span><i class="duration-legend"></i>Atención con ticket</span>
        <span><i class="manual-duration-legend"></i>Manual ST</span>
        <span><i class="no-case-duration-legend"></i>Finalizada sin casos</span>
        <span><i class="absent-duration-legend"></i>Ausente sin casos</span>
        <span><i class="absent-case-duration-legend"></i>Ausente con casos</span>
        <span><i class="gap-caution-legend"></i>Intervalo de 2 min</span>
        <span><i class="gap-alert-legend"></i>Intervalo desde 3 min</span>
      </div>
      <div class="executive-timeline-stats" aria-label="Estadísticas de ${escapeHtml(timeline.executive)}">
        <div><span>Duración promedio</span><strong>${formatDuration(durationStats.average)}</strong></div>
        <div><span>Intervalo máximo</span><strong>${formatDuration(gapStats.max)}</strong></div>
        <div><span>Intervalos desde 3 min</span><strong>${fmt.format(highlightedGaps.length)}</strong><small>${pct(highlightedGaps.length / Math.max(gaps.length, 1))} de los intervalos</small></div>
        <div><span>Tiempo total entre atenciones</span><strong>${formatDuration(totalGap)}</strong></div>
      </div>
      <div class="executive-chart-scroll"><div class="executive-chart" aria-live="polite"></div></div>
    </details>`;
  }).join("") || `<div class="empty">No existen ejecutivos con atenciones graficables.</div>`;
  $("#executiveTimelineList").querySelectorAll(".executive-timeline-item").forEach((details) => {
    const draw = () => {
      if (!details.open || details.dataset.drawn === "true") return;
      drawExecutiveTimeline(details.querySelector(".executive-chart"), timelines[Number(details.dataset.timelineIndex)]);
      details.dataset.drawn = "true";
    };
    details.addEventListener("toggle", draw);
    draw();
  });
}

function renderServiceTimes() {
  const baseServiceRecords = completeInteractionRecordsForCurrentFilters();
  const allStatusServiceRecords = completeInteractionRecordsForCurrentFilters(true);
  const classification = analyzeServiceClassification(baseServiceRecords);
  const allStatusClassification = analyzeServiceClassification(allStatusServiceRecords);
  const hostTicketStatusSummary = interactionStatusSummary(filterRecordsByServiceType(allStatusServiceRecords, "ticket"));
  const allAbsentRecords = absentInteractionRecords(allStatusServiceRecords);
  const selectedServiceType = $("#serviceTypeSelect").value || "all";
  const serviceRecords = filterRecordsByServiceType(baseServiceRecords, selectedServiceType);
  const absentRecords = filterRecordsByServiceType(allAbsentRecords, selectedServiceType);
  const selectedTypeLabels = {
    all: "todas las atenciones",
    ticket: "atenciones con ticket",
    manual: "interacciones manuales ST",
  };
  const result = analyzeServiceTimes(serviceRecords, baseServiceRecords);
  const anomalyCount = result.invalidDuration + result.overlaps;
  const missingAny = result.total - result.validCount - result.invalidDuration;
  const hasColumns = state.allRecords.some((row) => row.interactionStart || row.interactionEnd);
  const status = $("#serviceTimeStatus");
  $("#serviceHostTicketTotal").textContent = fmt.format(allStatusClassification.ticket);
  $("#serviceHostTicketStatus").textContent = hostTicketStatusSummary.map((item) => `${fmt.format(item.count)} ${item.label}`).join(" · ");
  $("#serviceTicketCount").textContent = fmt.format(classification.ticket);
  $("#serviceTicketShare").textContent = `${pct(classification.ticket / Math.max(classification.total, 1))} de las interacciones finalizadas`;
  $("#serviceManualCount").textContent = fmt.format(classification.manual);
  $("#serviceManualShare").textContent = `${pct(classification.manual / Math.max(classification.total, 1))} de las finalizadas · ${fmt.format(allStatusClassification.manual)} registradas en total`;
  $("#serviceUnclassifiedNote").textContent = allStatusClassification.unclassified
    ? `${fmt.format(allStatusClassification.unclassified)} interacciones, considerando todos los estados, no tienen número de ticket clasificable.`
    : "Las ST se excluyen de la reconstrucción de la cola de espera.";
  status.className = `time-status${hasColumns ? "" : " warning"}`;
  status.textContent = hasColumns
    ? `${fmt.format(result.total)} interacciones finalizadas revisadas en ${selectedTypeLabels[selectedServiceType]}; ${fmt.format(result.validCount)} tienen inicio y término válidos.`
    : "El archivo cargado no contiene información en las columnas de inicio y término.";
  $("#serviceValidCount").textContent = fmt.format(result.validCount);
  $("#serviceValidShare").textContent = `${pct(result.validCount / Math.max(result.total, 1))} de las interacciones analizadas`;
  $("#serviceDurationAverage").textContent = formatDuration(result.durationStats.average);
  $("#serviceDurationMedian").textContent = `Mediana: ${formatDuration(result.durationStats.median)}`;
  $("#serviceGapAverage").textContent = formatDuration(result.gapStats.average);
  $("#serviceGapMedian").textContent = `Mediana: ${formatDuration(result.gapStats.median)} · ${fmt.format(result.gapStats.count)} intervalos`;
  $("#serviceAnomalyCount").textContent = fmt.format(anomalyCount);
  $("#serviceAnomalyNote").textContent = `${fmt.format(result.invalidDuration)} términos anteriores al inicio · ${fmt.format(result.overlaps)} superposiciones`;
  $("#serviceQualityCards").innerHTML = `
    <div><span>Sin inicio</span><strong>${fmt.format(result.missingStart)}</strong><small>Interacciones sin fecha/hora de inicio</small></div>
    <div><span>Sin término</span><strong>${fmt.format(result.missingEnd)}</strong><small>Interacciones sin fecha/hora de fin</small></div>
    <div><span>Horario incompleto</span><strong>${fmt.format(missingAny)}</strong><small>Excluidas por faltar al menos uno de los datos</small></div>
    <div><span>Duración inválida</span><strong>${fmt.format(result.invalidDuration)}</strong><small>El término aparece antes del inicio</small></div>
    <div><span>Superposiciones</span><strong>${fmt.format(result.overlaps)}</strong><small>La siguiente atención comenzó antes de finalizar la anterior</small></div>`;
  const executiveRows = analyzeServiceTimesByExecutive(serviceRecords, baseServiceRecords, absentRecords);
  $("#executiveTimeTable").innerHTML = executiveRows.map((item) => `<tr>
    <td class="executive-name">${escapeHtml(item.executive)}</td>
    <td>${fmt.format(item.validCount)}</td>
    <td>${formatDuration(item.durationAverage)}</td>
    <td>${fmt.format(item.ticketCount)}</td>
    <td>${fmt.format(item.manualCount)}</td>
    <td class="${item.withoutCases ? "no-case-count" : ""}">${fmt.format(item.withoutCases)}</td>
    <td class="${item.absentTotal ? "absent-count" : ""}">${fmt.format(item.absentTotal)}</td>
    <td class="${item.absentWithCases ? "absent-case-count" : ""}">${fmt.format(item.absentWithCases)}</td>
    <td>${pct(item.manualShare)}</td>
    <td>${formatDuration(item.ticketDurationAverage)}</td>
    <td>${formatDuration(item.manualDurationAverage)}</td>
    <td class="${item.anomalies ? "time-anomaly" : ""}">${fmt.format(item.anomalies)}</td>
    <td class="${item.incomplete ? "time-warning" : ""}">${fmt.format(item.incomplete)}</td>
  </tr>`).join("") || `<tr><td colspan="13" class="empty">No existen ejecutivos con los filtros seleccionados.</td></tr>`;
  const officeQueueRecords = state.allRecords.filter((row) => row.office === $("#officeSelect").value);
  const timelineRecords = [...serviceRecords, ...absentRecords];
  const timelineScheduleRecords = [...baseServiceRecords, ...allAbsentRecords];
  renderExecutiveTimelines(timelineRecords, officeQueueRecords, timelineScheduleRecords, serviceRecords, baseServiceRecords);
}

function timeInputMinutes(selector) {
  const match = $(selector).value.match(/^(\d{2}):(\d{2})$/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function formattedTime(minutes) {
  if (minutes === null || minutes === undefined) return "—";
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function interactionDetail(profile, executive = null) {
  const minutes = profile.rows.map((row) => parseTimeMinutes(row.assignmentDateTime)).find((value) => value !== null) ?? null;
  return {
    interaction: profile.id,
    executive: executive || profile.executives.join(", ") || "Sin ejecutivo",
    time: formattedTime(minutes),
  };
}

function showFastInteractionDetails(details, title) {
  const uniqueDetails = [...new Map(details.map((detail) => [detail.interaction, detail])).values()]
    .sort((a, b) => String(a.interaction).localeCompare(String(b.interaction), "es", { numeric: true }));
  $("#fastInteractionDetailTitle").textContent = title;
  $("#fastInteractionDetailCount").textContent = `${fmt.format(uniqueDetails.length)} números de interacción asociados.`;
  $("#fastInteractionDetailTable").innerHTML = uniqueDetails.map((detail) => `<tr><td>${escapeHtml(detail.interaction)}</td><td>${escapeHtml(detail.executive)}</td><td>${escapeHtml(detail.time)}</td></tr>`).join("") || `<tr><td colspan="3" class="empty">No existen interacciones asociadas.</td></tr>`;
  $("#fastInteractionDetail").hidden = false;
  $("#fastInteractionDetail").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderRapidTimeAnalysis(result) {
  const boundarySelectors = ["#timeStart", "#timeCut1", "#timeCut2", "#timeEnd"];
  const boundaries = boundarySelectors.map(timeInputMinutes);
  const status = $("#fastTimeStatus");
  if (boundaries.some((value) => value === null) || !boundaries.every((value, index) => index === 0 || value > boundaries[index - 1])) {
    status.className = "time-status error";
    status.textContent = "Los horarios deben estar completos y avanzar en orden: Inicio < Corte 1 < Corte 2 < Fin.";
    $("#fastTimeTable").innerHTML = `<tr><td colspan="5" class="empty">Corrige los límites horarios para calcular los tramos.</td></tr>`;
    return;
  }

  const labels = [
    `${$("#timeStart").value}–${$("#timeCut1").value}`,
    `${$("#timeCut1").value}–${$("#timeCut2").value}`,
    `${$("#timeCut2").value}–${$("#timeEnd").value}`,
  ];
  labels.forEach((label, index) => { $(`#timeSegmentHeader${index + 1}`).textContent = label; });

  const executiveMap = new Map();
  const totals = { segments: [0, 0, 0], segmentDetails: [[], [], []], outside: 0, missing: 0, total: 0 };
  state.fastInteractionDrilldowns = new Map();
  for (const profile of result.rapidProfiles) {
    const minutes = profile.rows.map((row) => parseTimeMinutes(row.assignmentDateTime)).find((value) => value !== null) ?? null;
    let bucket = "missing";
    if (minutes !== null) {
      bucket = "outside";
      for (let index = 0; index < 3; index += 1) {
        const isLast = index === 2;
        if (minutes >= boundaries[index] && (isLast ? minutes <= boundaries[index + 1] : minutes < boundaries[index + 1])) {
          bucket = index;
          break;
        }
      }
    }
    for (const executive of profile.executives) {
      if (!executiveMap.has(executive)) executiveMap.set(executive, { name: executive, segments: [0, 0, 0], segmentDetails: [[], [], []], outside: 0, missing: 0, total: 0 });
      const target = executiveMap.get(executive);
      if (typeof bucket === "number") {
        target.segments[bucket] += 1;
        target.segmentDetails[bucket].push(interactionDetail(profile, executive));
      }
      else target[bucket] += 1;
      target.total += 1;
    }
    if (typeof bucket === "number") {
      totals.segments[bucket] += 1;
      totals.segmentDetails[bucket].push(interactionDetail(profile));
    }
    else totals[bucket] += 1;
    totals.total += 1;
  }

  const rows = [...executiveMap.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "es"));
  const assignedTotal = totals.segments.reduce((sum, value) => sum + value, 0);
  status.className = "time-status";
  status.textContent = `${fmt.format(assignedTotal)} atenciones rápidas asignadas a los tres tramos configurados.`;

  let drilldownSequence = 0;
  const drilldownButton = (details, value, title) => {
    if (!value) return "0";
    const key = `fast-detail-${drilldownSequence++}`;
    state.fastInteractionDrilldowns.set(key, { details, title });
    return `<button class="interaction-count-button" type="button" data-interaction-key="${key}" aria-label="${escapeHtml(title)}">${fmt.format(value)}</button>`;
  };
  const rowHtml = (item, label) => {
    const displayedTotal = item.segments.reduce((sum, value) => sum + value, 0);
    const allDetails = item.segmentDetails.flat();
    return `<tr><td>${escapeHtml(label)}</td>${item.segments.map((value, index) => `<td>${drilldownButton(item.segmentDetails[index], value, `${label} · ${labels[index]}`)}</td>`).join("")}<td>${drilldownButton(allDetails, displayedTotal, `${label} · Total de atenciones rápidas en tramos`)}</td></tr>`;
  };
  $("#fastTimeTable").innerHTML = rows.map((item) => rowHtml(item, item.name)).join("") + rowHtml(totals, "Total");
  $("#fastInteractionDetail").hidden = true;
}

function setOptions(select, values, allLabel, preserve = true) {
  const previous = preserve ? select.value : "";
  select.innerHTML = allLabel ? `<option value="">${allLabel}</option>` : "";
  for (const value of values) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    select.append(option);
  }
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
}

function populateFilters(initial = false) {
  const offices = unique(state.allRecords.map((row) => row.office));
  setOptions($("#officeSelect"), offices, null, !initial);
  if (initial && offices.length) $("#officeSelect").value = offices[0];
  const officeRows = state.allRecords.filter((row) => row.office === $("#officeSelect").value);
  setOptions($("#executiveSelect"), unique(officeRows.map((row) => row.executive)), "Todos los ejecutivos");
  setOptions($("#reasonSelect"), unique(officeRows.map((row) => row.reason)), "Todos los motivos");
}

function applyFilters(resetDependent = false) {
  if (resetDependent) {
    $("#executiveSelect").value = "";
    $("#reasonSelect").value = "";
    populateFilters(false);
  }
  const office = $("#officeSelect").value;
  const executive = $("#executiveSelect").value;
  const reason = $("#reasonSelect").value;
  state.filteredAllStatuses = state.allRecords.filter((row) => row.office === office && (!executive || row.executive === executive) && (!reason || row.reason === reason));
  state.filtered = finalizedInteractionRecords(state.filteredAllStatuses);
  state.analysis = analyze(state.filtered);
  populateRequirementSelector();
  render();
}

function populateRequirementSelector() {
  const select = $("#requirementSelect");
  const previous = select.value;
  const options = state.analysis.subreasons.map((item) => item.name);
  setOptions(select, options, null, false);
  select.value = options.includes(previous) ? previous : options[0] || "";
}

function renderHeader() {
  const analysis = state.analysis;
  const office = $("#officeSelect").value;
  const dates = state.filteredAllStatuses.map((row) => parseDate(row.date)).filter(Boolean).sort((a, b) => a - b);
  const allInteractions = interactionGroups(state.filteredAllStatuses).size;
  const statusSummary = interactionStatusSummary(state.filteredAllStatuses);
  const dateText = dates.length
    ? dates[0].toLocaleDateString("es-CL") === dates.at(-1).toLocaleDateString("es-CL")
      ? dates[0].toLocaleDateString("es-CL", { day: "2-digit", month: "long", year: "numeric" })
      : `${dates[0].toLocaleDateString("es-CL")} – ${dates.at(-1).toLocaleDateString("es-CL")}`
    : "Período no informado";
  $("#officeTitle").textContent = office;
  $("#periodLabel").textContent = `${dateText} · ${fmt.format(state.filtered.length)} filas finalizadas de ${fmt.format(state.filteredAllStatuses.length)} totales`;
  $("#kpiInteractions").textContent = fmt.format(analysis.interactions);
  $("#kpiInteractionNote").textContent = `${pct(analysis.interactions / Math.max(allInteractions, 1))} de las interacciones registradas`;
  $("#kpiAllInteractions").textContent = fmt.format(allInteractions);
  $("#kpiAllInteractionNote").textContent = statusSummary.map((item) => `${fmt.format(item.count)} ${item.label}`).join(" · ");
  $("#kpiCases").textContent = fmt.format(analysis.cases);
  $("#kpiSubreasons").textContent = fmt.format(analysis.subreasons.length);
  $("#kpiMultiple").textContent = pct(analysis.interactions ? analysis.multiple / analysis.interactions : 0);
  const excludedProtocolCases = analysis.cases - analysis.demandCases;
  $("#kpiCaseNote").textContent = excludedProtocolCases
    ? `${fmt.format(excludedProtocolCases)} actualizaciones protocolares separadas del análisis`
    : `${(analysis.cases / Math.max(analysis.interactions, 1)).toFixed(1).replace(".", ",")} casos por atención`;
  $("#kpiMultipleNote").textContent = `${fmt.format(analysis.multiple)} atenciones con varios tipos`;
}

function renderSubreasonBars() {
  const limit = Number($("#topCount").value);
  const data = state.analysis.subreasons.slice(0, limit);
  const max = data[0]?.interactions || 1;
  $("#subreasonBars").innerHTML = data.length ? data.map((item) => `
    <div class="bar-row" title="${escapeHtml(item.name)}">
      <div class="bar-label">${escapeHtml(item.name)}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${item.interactions / max * 100}%"></div></div>
      <div class="bar-value">${fmt.format(item.interactions)} <small>· ${pct(item.interactions / Math.max(state.analysis.interactions, 1))}</small></div>
    </div>`).join("") : `<div class="empty">No hay requerimientos para estos filtros.</div>`;
}

function renderInsights() {
  const a = state.analysis;
  const top = a.subreasons[0];
  const top3 = a.subreasons.slice(0, 3).reduce((sum, item) => sum + item.interactions, 0);
  const single = a.interactions - a.multiple;
  const mostPattern = a.patterns[0];
  const excludedProtocolCases = a.cases - a.demandCases;
  const insights = top ? [
    `<strong>${escapeHtml(top.name)}</strong> es el requerimiento con mayor alcance: aparece en ${fmt.format(top.interactions)} atenciones (${pct(top.interactions / a.interactions)}).`,
    `Los tres submotivos principales acumulan ${fmt.format(top3)} apariciones en atenciones. Pueden solaparse cuando llegan juntos.`,
    `${pct(single / a.interactions)} de las atenciones son de un solo tipo; ${fmt.format(a.multiple)} combinan dos o más submotivos.`,
    mostPattern ? `El tipo de atención más repetido reúne <strong>${fmt.format(mostPattern.count)}</strong> interacciones con la misma combinación de requerimientos.` : "",
    excludedProtocolCases ? `Se excluyeron <strong>${fmt.format(excludedProtocolCases)}</strong> actualizaciones de preferencias de contacto que acompañaban otros requerimientos.` : "",
  ] : ["No hay información suficiente con los filtros actuales."];
  $("#insightList").innerHTML = insights.filter(Boolean).map((text, index) => `<div class="insight"><span class="insight-number">${index + 1}</span><p>${text}</p></div>`).join("");
}

function renderReasons() {
  const data = state.analysis.reasons.slice(0, 8);
  const max = data[0]?.count || 1;
  $("#reasonList").innerHTML = data.map((item) => `<div class="reason-item"><span>${escapeHtml(item.name)}</span><div class="reason-line"><i style="width:${item.count / max * 100}%"></i></div><b>${pct(item.count / Math.max(state.analysis.demandCases, 1))}</b></div>`).join("") || `<div class="empty">Sin datos</div>`;
}

function renderComplexity() {
  const a = state.analysis;
  const multipleShare = a.interactions ? a.multiple / a.interactions : 0;
  const simple = a.interactions - a.multiple;
  const donut = $("#complexityDonut");
  donut.style.background = `conic-gradient(var(--teal) 0 ${multipleShare * 100}%, #d9e0dc ${multipleShare * 100}% 100%)`;
  donut.querySelector("strong").textContent = pct(multipleShare);
  $("#complexityLegend").innerHTML = `
    <div class="legend-item"><i class="legend-dot" style="background:var(--teal)"></i><span>Múltiples</span><b>${fmt.format(a.multiple)}</b></div>
    <div class="legend-item"><i class="legend-dot" style="background:#d9e0dc"></i><span>Un solo tipo</span><b>${fmt.format(simple)}</b></div>`;
}

function renderMiniRanking(target, data, denominator, emptyText) {
  const max = data[0]?.count || 1;
  $(target).innerHTML = data.slice(0, 8).map((item) => `<div class="reason-item"><span>${escapeHtml(item.name)}</span><div class="reason-line"><i style="width:${item.count / max * 100}%"></i></div><b>${fmt.format(item.count)} · ${pct(item.count / Math.max(denominator, 1))}</b></div>`).join("") || `<div class="empty">${emptyText}</div>`;
}

function populateCombinationExecutiveSelector(result) {
  const select = $("#combinationExecutiveSelect");
  const previous = select.value;
  const executives = unique(result.combinations.flatMap((combination) => combination.executives.map((item) => item.name)));
  setOptions(select, executives, "Todos los ejecutivos", false);
  select.value = executives.includes(previous) ? previous : "";
}

function renderCombinationExecutiveAnalysis(result) {
  const selectedExecutive = $("#combinationExecutiveSelect").value;
  const rows = result.combinations.map((combination) => {
    const selectedParticipation = selectedExecutive
      ? combination.executives.find((item) => item.name === selectedExecutive)
      : null;
    if (selectedExecutive && !selectedParticipation) return null;
    return {
      ...combination,
      displayedExecutive: selectedExecutive || combination.leadingExecutive,
      displayedCount: selectedParticipation?.count ?? combination.leadingCount,
    };
  }).filter(Boolean).sort((a, b) => selectedExecutive
    ? b.displayedCount - a.displayedCount || b.count - a.count
    : b.count - a.count);

  $("#combinationExecutiveHeader").textContent = selectedExecutive ? "Ejecutivo analizado" : "Ejecutivo principal";
  $("#combinationExecutiveContext").textContent = selectedExecutive
    ? `${selectedExecutive}: ${fmt.format(rows.reduce((sum, row) => sum + row.displayedCount, 0))} atenciones distribuidas en ${fmt.format(rows.length)} combinaciones.`
    : `Vista general de ${fmt.format(rows.length)} combinaciones; se muestra el ejecutivo con mayor participación en cada una.`;
  $("#combinationExecutiveTable").innerHTML = rows.map((combination) => `<tr>
    <td class="executive-name">${escapeHtml(combination.displayedExecutive)}</td>
    <td><div class="combination-label">${combination.companions.map((name) => `<span class="tag">${escapeHtml(name)}</span>`).join("")}</div></td>
    <td>${fmt.format(combination.displayedCount)}</td>
  </tr>`).join("") || `<tr><td colspan="3" class="empty">Este ejecutivo no registra combinaciones para el requerimiento seleccionado.</td></tr>`;
}

function renderRequirementExplorer() {
  const selected = $("#requirementSelect").value;
  if (!selected) return;
  const result = analyzeSelectedRequirement(state.filtered, selected);
  $("#reqTotal").textContent = fmt.format(result.total);
  $("#reqShare").textContent = `${pct(result.share)} de las atenciones filtradas`;
  $("#reqExclusive").textContent = fmt.format(result.exclusive);
  $("#reqExclusiveShare").textContent = `${pct(result.exclusive / Math.max(result.total, 1))} solo por este requerimiento`;
  $("#reqShared").textContent = fmt.format(result.shared);
  $("#reqSharedShare").textContent = `${pct(result.shared / Math.max(result.total, 1))} junto con otros`;
  $("#reqCases").textContent = fmt.format(result.cases);
  $("#reqCaseRatio").textContent = `${(result.cases / Math.max(result.total, 1)).toFixed(1).replace(".", ",")} casos por atención involucrada`;
  $("#reqAssociationTitle").textContent = `Qué aparece junto con “${selected}”`;

  const max = result.associations[0]?.count || 1;
  $("#requirementAssociations").innerHTML = result.associations.slice(0, 12).map((item) => `<div class="association-row"><span class="association-name">${escapeHtml(item.name)}</span><div class="bar-track"><div class="bar-fill" style="width:${item.count / max * 100}%"></div></div><span class="association-metric">${fmt.format(item.count)} · ${pct(item.conditional)}</span><span class="affinity ${item.affinity >= 1.5 ? "strong" : ""}">${item.affinity.toFixed(1).replace(".", ",")}× afinidad</span></div>`).join("") || `<div class="empty">Este requerimiento no aparece acompañado por otros tipos.</div>`;

  const leadingAssociation = result.associations[0];
  const leadingReason = result.relatedReasons[0];
  $("#requirementNarrative").innerHTML = `
    <div class="narrative-block"><strong>${pct(result.exclusive / Math.max(result.total, 1))} llega de forma exclusiva</strong><p>${fmt.format(result.exclusive)} de ${fmt.format(result.total)} atenciones se explican únicamente por este requerimiento.</p></div>
    <div class="narrative-block"><strong>${pct(result.shared / Math.max(result.total, 1))} llega acompañado</strong><p>${fmt.format(result.shared)} atenciones contienen al menos otra necesidad real del cliente.</p></div>
    ${leadingAssociation ? `<div class="narrative-block"><strong>Asociación principal</strong><p>“${escapeHtml(leadingAssociation.name)}” aparece en ${fmt.format(leadingAssociation.count)} de estas atenciones y presenta una afinidad de ${leadingAssociation.affinity.toFixed(1).replace(".", ",")}×.</p></div>` : ""}
    ${leadingReason ? `<div class="narrative-block"><strong>Motivo acompañante principal</strong><p>${escapeHtml(leadingReason.name)} participa en ${fmt.format(leadingReason.count)} atenciones compartidas.</p></div>` : ""}`;

  renderMiniRanking("#relatedReasons", result.relatedReasons, result.shared, "No existen motivos acompañantes.");
  renderMiniRanking("#requirementExecutives", result.exclusiveExecutives, result.exclusive, "No existen atenciones exclusivas para este requerimiento.");
  populateCombinationExecutiveSelector(result);
  renderCombinationExecutiveAnalysis(result);
}

function renderRapidAttention() {
  const result = analyzeRapidAttention(completeInteractionRecordsForCurrentFilters());
  state.fastRapidProfiles = result.rapidProfiles;
  $("#fastTotal").textContent = fmt.format(result.total);
  $("#fastShare").textContent = `${pct(result.share)} de las atenciones del filtro`;
  $("#fastLeadExecutive").textContent = result.lead.name;
  $("#fastLeadShare").textContent = `${fmt.format(result.lead.rapid)} atenciones · ${pct(result.lead.rapid / Math.max(result.total, 1))} del total rápido`;
  $("#fastOutside").textContent = fmt.format(result.outsideLead);
  $("#fastOutsideShare").textContent = `${pct(result.outsideLead / Math.max(result.total, 1))} realizado por otros ejecutivos`;
  $("#fastCombinationCount").textContent = fmt.format(result.combinations.length);

  $("#fastExecutiveTable").innerHTML = result.executives.map((item, index) => `<tr class="${index === 0 ? "fast-executive-lead" : ""}">
    <td>${escapeHtml(item.name)}</td>
    <td>${fmt.format(item.rapid)}</td>
    <td>${pct(item.rapid / Math.max(result.total, 1))}</td>
    <td>${fmt.format(item.other)}</td>
    <td>${pct(item.rapid / Math.max(item.total, 1))}</td>
  </tr>`).join("") || `<tr><td colspan="5" class="empty">No se encontraron atenciones rápidas.</td></tr>`;

  $("#fastCombinationList").innerHTML = result.combinations.map((item, index) => `<div class="pattern-row">
    <span class="pattern-rank">${String(index + 1).padStart(2, "0")}</span>
    <div class="pattern-tags">${item.name.split("|||").map((name) => `<span class="tag">${escapeHtml(name)}</span>`).join("")}</div>
    <span class="pattern-count">${fmt.format(item.count)}<small>${pct(item.count / Math.max(result.total, 1))}</small></span>
  </div>`).join("") || `<div class="empty">No existen combinaciones rápidas con estos filtros.</div>`;
  renderRapidTimeAnalysis(result);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]);
}

function render() {
  renderHeader();
  renderSubreasonBars();
  renderInsights();
  renderReasons();
  renderComplexity();
  renderRequirementExplorer();
  renderRapidAttention();
  renderServiceTimes();
}

function showDashboard(payload) {
  const cleaned = excludeShortManualTests(payload.records);
  state.allRecords = cleaned.records;
  state.metadata = {
    ...payload.metadata,
    sourceRows: payload.metadata.rows,
    rows: cleaned.records.length,
    excludedShortManualTests: cleaned.excludedInteractions,
  };
  populateFilters(true);
  applyFilters();
  const exclusionNote = cleaned.excludedInteractions
    ? ` · ${fmt.format(cleaned.excludedInteractions)} pruebas ST menores a 1 min excluidas`
    : "";
  $("#sourceStatus").textContent = `${payload.metadata.fileName} · ${fmt.format(cleaned.records.length)} registros analizados${exclusionNote}`;
  $("#loadingState").hidden = true;
  $("#errorState").hidden = true;
  $("#dashboard").hidden = false;
}

function showError(message) {
  $("#loadingState").hidden = true;
  $("#dashboard").hidden = true;
  $("#errorState").hidden = false;
  $("#errorTitle").textContent = "No pudimos abrir el archivo";
  $("#errorMessage").textContent = message;
  $("#sourceStatus").textContent = "Sin archivo cargado";
}

function showEmpty() {
  $("#loadingState").hidden = true;
  $("#dashboard").hidden = true;
  $("#errorState").hidden = false;
  $("#errorTitle").textContent = "Carga un archivo de atenciones";
  $("#errorMessage").textContent = "Selecciona un Excel .xlsx para comenzar. El procesamiento se realizará íntegramente en este navegador.";
  $("#retryButton").textContent = "Seleccionar Excel";
  $("#sourceStatus").textContent = "Esperando archivo";
}

async function uploadFile(file) {
  if (!file) return;
  $("#errorState").hidden = true;
  $("#dashboard").hidden = true;
  $("#loadingState").hidden = false;
  $("#sourceStatus").textContent = `Leyendo ${file.name}…`;
  try {
    showDashboard(await parseWorkbookFile(file));
  } catch (error) {
    showError(error.message);
  } finally {
    $("#fileInput").value = "";
  }
}

$("#uploadButton").addEventListener("click", () => $("#fileInput").click());
$("#retryButton").addEventListener("click", () => $("#fileInput").click());
$("#fileInput").addEventListener("change", (event) => uploadFile(event.target.files[0]));
$("#officeSelect").addEventListener("change", () => applyFilters(true));
$("#executiveSelect").addEventListener("change", () => applyFilters());
$("#reasonSelect").addEventListener("change", () => applyFilters());
$("#topCount").addEventListener("change", renderSubreasonBars);
$("#requirementSelect").addEventListener("change", renderRequirementExplorer);
$("#combinationExecutiveSelect").addEventListener("change", () => {
  const selectedRequirement = $("#requirementSelect").value;
  if (selectedRequirement) renderCombinationExecutiveAnalysis(analyzeSelectedRequirement(state.filtered, selectedRequirement));
});
$("#fastTotalButton").addEventListener("click", () => {
  showFastInteractionDetails(state.fastRapidProfiles.map((profile) => interactionDetail(profile)), "Todas las atenciones rápidas");
});
$("#fastTimeTable").addEventListener("click", (event) => {
  const button = event.target.closest("[data-interaction-key]");
  if (!button) return;
  const drilldown = state.fastInteractionDrilldowns.get(button.dataset.interactionKey);
  if (drilldown) showFastInteractionDetails(drilldown.details, drilldown.title);
});
$("#closeFastInteractionDetail").addEventListener("click", () => { $("#fastInteractionDetail").hidden = true; });
[$("#timeStart"), $("#timeCut1"), $("#timeCut2"), $("#timeEnd")].forEach((input) => input.addEventListener("input", renderRapidAttention));
$("#serviceTypeSelect").addEventListener("change", renderServiceTimes);
$("#clearFilters").addEventListener("click", () => {
  $("#executiveSelect").value = "";
  $("#reasonSelect").value = "";
  $("#serviceTypeSelect").value = "all";
  applyFilters();
});
$$('.tab').forEach((tab) => tab.addEventListener("click", () => {
  $$('.tab').forEach((item) => item.classList.toggle("active", item === tab));
  $$('.view').forEach((view) => view.classList.toggle("active", view.id === `view-${tab.dataset.view}`));
  if (tab.dataset.view === "times") requestAnimationFrame(() => {
    $("#executiveTimelineList").querySelectorAll(".executive-timeline-item[open]").forEach((details) => {
      const timeline = state.serviceTimelineExecutives[Number(details.dataset.timelineIndex)];
      if (timeline) drawExecutiveTimeline(details.querySelector(".executive-chart"), timeline);
    });
  });
}));

showEmpty();
