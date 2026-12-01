const $ = id => document.getElementById(id);
const api = window.PCLAM_API || '';
let provinces = [], current = null, map, overlays = [];
const modes = {combined: ['npaaad', 'safdz'], npaaad: ['npaaad'], safdz: ['safdz']};
const workbookModes = ['npaaad', 'safdz', 'combined'];
const workbookLabels = ['NPAAAD', 'SAFDZ', 'Both'];
const labels = {csv:'CSV table', 'npaaad.csv':'NPAAAD CSV', 'safdz.csv':'SAFDZ CSV',xlsx:'Excel matrix',pdf:'PDF assessment report',gpkg:'GeoPackage',
  'shp.zip':'Shapefile ZIP',geojson:'GeoJSON','qa.json':'QA/QC JSON','map.png':'Map PNG','map.pdf':'Map PDF','map.jpg':'Download JPEG map'};
const number = new Intl.NumberFormat('en-PH', {maximumFractionDigits: 2});
function node(tag, text, parent) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (parent) parent.append(element);
  return element;
}
function option(select, value, title) { const o = node('option', title, select); o.value = value; }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function fetchData(path, options, retries = 0, timeoutMs) {
  let response;
  for (let attempt = 0; ; attempt++) {
    try {
      const request = timeoutMs ? {...options, signal: AbortSignal.timeout(timeoutMs)} : options;
      response = await fetch(api + path, request);
      if (response.ok) return await response.json();
      if (![502, 503, 504].includes(response.status) || attempt === retries) break;
    } catch (error) {
      if (attempt === retries) throw error;
    }
    await wait(1500 * 2 ** attempt);
  }
  const detail = (await response.json().catch(() => null))?.detail;
  const error = new Error(typeof detail === 'string' ? detail : 'The GIS service is temporarily unavailable.');
  error.status = response.status;
  throw error;
}

let processingReady;
function waitForProcessing() {
  // Share the live catalog check while the processing service is starting.
  // The bundled catalog is usable for selection before processing is ready.
  if (!processingReady) {
    processingReady = fetchData('/api/catalog', undefined, 2, 40_000)
      .catch(() => { throw new Error('Could not connect to the GIS service. Try again in a moment.'); })
      .finally(() => { processingReady = null; });
  }
  return processingReady;
}
function updateAvailability() {
  const candidates = provinces.filter(p => ($('region').value === 'Nationwide' || p.region === $('region').value) &&
    (!$('province').value || p.id === $('province').value));
  const eligible = candidates.filter(p => p.land_available && modes[$('mode').value].every(key => p.coverage.includes(key)));
  $('availability').textContent = candidates.length && !eligible.length
    ? 'Required source layers are unavailable for this selection.'
    : eligible.length < candidates.length ? 'Partial coverage. ' + eligible.length + ' of ' + candidates.length + ' areas have the required layers.' : '';
  $('run').disabled = eligible.length === 0 || Boolean(current);
  const area = selection();
  const canShowTotals = area.region && area.region !== 'Nationwide' && !area.municipality &&
    $('settings').querySelector('input[name=output]:checked').value === 'table';
  $('show-area-totals').hidden = !canShowTotals;
  $('show-area-totals').disabled = Boolean(current);
  $('run-label').textContent = canShowTotals ? 'Generate detailed table' : 'Generate output';
  if (!canShowTotals || areaTotalsSelection !== summarySelection(area)) {
    $('area-totals').hidden = true;
  }
}

function resetArea(id, text) {
  $(id).replaceChildren();
  option($(id), '', text);
  $(id).disabled = true;
}

function selection() {
  return Object.fromEntries(['region','province','municipality','barangay'].map(key => [key, $(key).value || null]));
}

let areaTotalsSelection, areaTotalsRequest, summarySerial = 0;
const summarySelection = area => JSON.stringify([area.region, area.province]);

async function showAreaTotals(scroll = false) {
  const area = selection();
  const areaKey = summarySelection(area);
  const mode = workbookModes.indexOf($('mode').value);
  const title = area.province ? $('province').selectedOptions[0].textContent : area.region;
  const panel = $('area-totals');
  const filter = $('area-totals-crop');
  const chosenCrop = areaKey === areaTotalsSelection ? filter.value : '';
  const serial = ++summarySerial;
  areaTotalsSelection = areaKey;
  panel.hidden = false;
  $('results').hidden = true;
  $('area-totals-title').textContent = title + ' crop totals';
  $('area-totals-note').textContent = 'Loading saved crop totals…';
  $('area-totals-data').hidden = true;
  if (scroll) panel.scrollIntoView?.({block:'nearest'});

  try {
    if (!areaTotalsRequest) {
      areaTotalsRequest = fetchData('/api/area-crop-totals', undefined, 1, 15_000).catch(error => {
        areaTotalsRequest = null;
        throw error;
      });
    }
    const workbook = await areaTotalsRequest;
    if (serial !== summarySerial || panel.hidden) return;
    const areas = provinces.filter(p => p.region === area.region && (!area.province || p.id === area.province));
    const covered = areas.filter(p => workbook.areas[p.id]?.coverage[mode]);
    if (!covered.length) {
      $('area-totals-note').textContent = 'The source workbook has no coverage for this area and assessment type.';
      return;
    }
    const totals = new Map();
    for (const place of covered) {
      for (const [crop, values] of Object.entries(workbook.areas[place.id].crops)) {
        totals.set(crop, (totals.get(crop) ?? 0) + values[mode]);
      }
    }
    const crops = [...totals.keys()].sort((a, b) => a.localeCompare(b, 'en-PH'));
    filter.replaceChildren();
    option(filter, '', 'All crops in the source workbook');
    crops.forEach(crop => option(filter, crop, crop));
    filter.value = totals.has(chosenCrop) ? chosenCrop : '';
    const column = workbookLabels[mode] + ' (ha)';
    $('area-totals-heading').textContent = column;
    let note = workbook.source + ' · ' + covered.length + ' of ' + areas.length + ' areas covered.';
    if (covered.length < areas.length) {
      note += ' Missing coverage for ' + areas.filter(p => !covered.includes(p)).map(p => p.name).join(', ') + '.';
    }
    if (mode === 2) note += ' Both counts land in either zone once.';
    note += ' Rice includes its subtypes, so some crop rows overlap.';
    $('area-totals-note').textContent = note;
    const visibleRows = () => (filter.value ? [filter.value] : crops).map(crop => [crop, totals.get(crop)]);
    filter.onchange = () => {
      const body = $('area-totals-rows');
      body.replaceChildren();
      visibleRows().forEach(row => renderZoneRow(body, row));
    };
    $('area-totals-download').onclick = () => {
      const csvCell = value => typeof value === 'number' ? value.toFixed(8) : '"' + value.replaceAll('"', '""') + '"';
      const csv = [['Crop', column], ...visibleRows()].map(row => row.map(csvCell).join(',')).join('\r\n');
      const href = URL.createObjectURL(new Blob(['\ufeff', csv], {type:'text/csv;charset=utf-8'}));
      const link = node('a', undefined, panel);
      link.href = href;
      link.download = 'pclam-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '') + '-crop-totals.csv';
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    };
    filter.onchange();
    $('area-totals-data').hidden = false;
  } catch (error) {
    if (serial === summarySerial && !panel.hidden) $('area-totals-note').textContent = error.message;
  }
}

$('show-area-totals').onclick = () => showAreaTotals(true);
$('settings').querySelectorAll('input[name=output]').forEach(format => format.onchange = updateAvailability);

let areaRequest = 0;
let previewRequest = 0;
let previewLayer;
async function previewBoundary() {
  const serial = ++previewRequest;
  const area = selection();
  if (previewLayer) previewLayer.remove();
  if (!map || !area.region) return;
  if (area.region === 'Nationwide') {
    overlays.forEach(layer => layer.remove());
    overlays = [];
    $('legend').replaceChildren();
    return;
  }
  map.invalidateSize({pan: false});
  $('map-title').textContent = ['barangay','municipality','province','region'].map(key =>
    area[key] ? $(key).selectedOptions[0]?.textContent : null).filter(Boolean).join(' · ');
  try {
    await waitForProcessing();
    if (serial !== previewRequest || current) return;
    const query = new URLSearchParams(Object.entries(area).filter(([, id]) => id));
    const shape = await fetchData('/api/boundary?' + query, undefined, 3);
    if (serial !== previewRequest || current) return;
    overlays.forEach(layer => layer.remove());
    overlays = [];
    previewLayer = L.geoJSON(shape, {style:{color:'#e9f89c',weight:2,fillOpacity:0}}).addTo(map);
    if (previewLayer.getBounds().isValid()) map.fitBounds(previewLayer.getBounds(), {padding:[18,18],maxZoom:17});
  } catch (error) {
    if (serial === previewRequest && !current) $('availability').textContent = error.message;
  }
}

$('region').onchange = () => {
  resetCropOptions();
  areaRequest++;
  const nationwide = $('region').value === 'Nationwide';
  if ($('map-panel').hidden !== nationwide) $('results').hidden = true;
  $('map-panel').hidden = nationwide;
  $('workspace').classList.toggle('table-only', nationwide);
  for (const format of $('settings').querySelectorAll('input[name=output]')) {
    format.disabled = nationwide && format.value !== 'table';
    format.closest('label').hidden = format.disabled;
    if (nationwide && format.value === 'table') format.checked = true;
  }
  resetArea('province', 'Entire region');
  resetArea('municipality', 'Entire province');
  resetArea('barangay', 'Entire municipality or city');
  const items = provinces.filter(p => p.region === $('region').value);
  $('province').disabled = items.length === 0;
  items.forEach(row => option($('province'), row.id, row.name));
  updateAvailability();
  previewBoundary();
};

async function loadChildren(id, path) {
  const serial = ++areaRequest;
  if (!path) return;
  try {
    await waitForProcessing();
    if (serial !== areaRequest) return;
    const rows = await fetchData(path, undefined, 3);
    if (serial !== areaRequest) return;
    for (const row of rows) option($(id), row.id, row.name);
    $(id).disabled = rows.length === 0;
  } catch (error) {
    if (serial === areaRequest) $('availability').textContent = error.message;
  }
}

$('province').onchange = () => {
  resetCropOptions();
  resetArea('municipality', 'Entire province');
  resetArea('barangay', 'Entire municipality or city');
  const {province} = selection();
  updateAvailability();
  previewBoundary();
  loadChildren('municipality', province && '/api/areas/' + encodeURIComponent(province) + '/municipalities');
};
$('municipality').onchange = () => {
  resetCropOptions();
  resetArea('barangay', 'Entire municipality or city');
  const {province, municipality} = selection();
  updateAvailability();
  previewBoundary();
  loadChildren('barangay', municipality && '/api/areas/' + encodeURIComponent(province)
    + '/municipalities/' + encodeURIComponent(municipality) + '/barangays');
};
$('barangay').onchange = () => {
  resetCropOptions();
  updateAvailability();
  previewBoundary();
};
$('mode').onchange = () => {
  updateAvailability();
  if (!$('area-totals').hidden) showAreaTotals();
};
let cropRequest = 0;
let loadedCropArea = null;
let loadingCropArea = null;

function resetCropOptions() {
  cropRequest++;
  loadedCropArea = null;
  loadingCropArea = null;
  $('crop-picker').open = false;
  $('crop-label').textContent = 'All mapped crops';
  $('crops').replaceChildren();
}

function renderCropOptions(crops) {
  $('crops').replaceChildren();
  if (!crops.length) {
    node('p', 'No mapped crops were found in the land-use data for this area.', $('crops'));
    return;
  }
    const all = node('label', undefined, $('crops'));
    const allCheckbox = node('input', undefined, all);
    allCheckbox.type = 'checkbox'; allCheckbox.checked = true;
    all.append(' All mapped crops');
    const boxes = crops.map(({name, labels}) => {
      const line = node('label', undefined, $('crops'));
      const input = node('input', undefined, line);
      input.type = 'checkbox'; input.value = name;
      const sourceLabels = labels.filter(label => label.toLowerCase() !== name.toLowerCase());
      line.append(' ' + name + (sourceLabels.length ? ' (' + sourceLabels.join(', ') + ')' : ''));
      input.onchange = () => {
        const count = boxes.filter(b => b.checked).length;
        allCheckbox.checked = count === 0;
        $('crop-label').textContent = count ? count + ' selected' : 'All mapped crops';
      };
      return input;
    });
    allCheckbox.onchange = () => {
      allCheckbox.checked = true;
      boxes.forEach(b => b.checked = false);
      $('crop-label').textContent = 'All mapped crops';
    };
}

async function loadCropOptions() {
  const area = selection();
  const key = JSON.stringify(area);
  if (!area.region) {
    $('crops').replaceChildren();
    node('p', 'Select an assessment area to see its mapped crops.', $('crops'));
    return;
  }
  if (loadedCropArea === key || loadingCropArea === key) return;
  const serial = ++cropRequest;
  loadingCropArea = key;
  $('crops').replaceChildren();
  const message = node('p', 'Connecting to the GIS service…', $('crops'));
  message.setAttribute('role', 'status');
  try {
    await waitForProcessing();
    if (serial !== cropRequest) return;
    message.textContent = 'Reading crop labels from the land-use data…';
    const job = await fetchData('/api/crop-options', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: key
    });
    while (serial === cropRequest) {
      const state = await fetchData('/api/jobs/' + job.id, undefined, 3);
      if (serial !== cropRequest) return;
      if (state.status === 'complete') {
        loadedCropArea = key;
        renderCropOptions(state.result.crops);
        return;
      }
      if (['failed', 'cancelled'].includes(state.status)) throw new Error(state.stage);
      message.textContent = state.stage;
      await wait(2500);
    }
  } catch (error) {
    if (serial === cropRequest) message.textContent = error.message + ' Close and reopen this list to retry.';
  } finally {
    if (serial === cropRequest) loadingCropArea = null;
  }
}

$('crop-picker').addEventListener('toggle', () => {
  if ($('crop-picker').open) loadCropOptions();
});

async function init() {
  if (window.L) {
    map = L.map('map').setView([12.55, 122.5], 5);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19, attribution: 'Tiles © Esri — Maxar, Earthstar Geographics, and the GIS User Community'
    }).addTo(map);
    L.control.scale({imperial: false}).addTo(map);
  }
  try {
    const catalog = await Promise.any([
      waitForProcessing(),
      wait(700).then(async () => {
        const response = await fetch('./catalog.json');
        if (!response.ok) throw new Error('The saved GIS catalog is unavailable.');
        return response.json();
      })
    ]);
    provinces = catalog.provinces;
    $('region').replaceChildren();
    option($('region'), '', 'Choose a region');
    option($('region'), 'Nationwide', 'Nationwide (table)');
    [...new Set(provinces.map(p => p.region))].forEach(name => option($('region'), name, name));
  } catch (error) {
    $('availability').textContent = 'The GIS catalog could not be loaded. Refresh the page to retry.';
    $('region').options[0].textContent = 'GIS catalog unavailable';
  }
}
function renderZoneRow(parent, values) {
  const row = node('tr', undefined, parent);
  node('th', values[0], row).scope = 'row';
  for (const value of values.slice(1)) node('td', number.format(value), row);
}

function renderStats(result, id) {
  $('results').hidden = false;
  $('map-title').textContent = result.area;
  $('badge').textContent = result.level.toUpperCase() + ' · SATELLITE';
  const qa = result.qa || {};
  const available = qa.source_crop_labels || [];
  const unknown = Object.keys(qa.unmapped_land_classes_ha || {});
  let note = result.focused ? 'Crop hectares inside the selected agricultural zones. Combined mode counts shared areas once.'
    : 'Hectares calculated within the selected boundary.';
  if (result.focused && result.features === 0 && Object.keys(result.stats).length) {
    note = 'Crops were found, but none intersected the selected agricultural zones.';
  }
  if (!Object.keys(result.stats).length) {
    if (qa.land_polygons === 0) note = 'No land-use polygons intersect the selected boundary.';
    else if (available.length) note = 'No polygons matched the selected crops. Crops found in this area: ' + available.join(', ') + '.';
    else if (unknown.length) note = 'Land-use polygons were found, but none had a confirmed crop label.';
    else note = 'No crop polygons were identified in the land-use data for this area.';
  }
  if (unknown.length) note += ' Unconfirmed source labels are listed in the QA/QC report.';
  if (result.missing_provinces?.length) note += ' Partial coverage. Excluded: ' + result.missing_provinces.join(', ') + '.';
  $('result-note').textContent = note;
  const rows = Object.entries(result.stats).sort((a, b) => b[1]['Total mapped'] - a[1]['Total mapped']);
  const fields = [...new Set(['Total mapped', ...rows.flatMap(([, values]) => Object.keys(values))])];
  const totals = Object.fromEntries(fields.map(field => [field, rows.reduce((sum, [, r]) => sum + (r[field] || 0) * (field.endsWith('(%)') && !field.startsWith('Share of ') ? r['Total mapped'] / rows.reduce((total, [, crop]) => total + crop['Total mapped'], 0) : 1), 0)]));
  $('cards').hidden = result.level === 'Nationwide';
  $('chart').hidden = $('cards').hidden;
  $('cards').replaceChildren();
  for (const field of ['Within selected zone(s)', 'Total mapped', 'Agricultural NPAAAD', 'Agricultural SAFDZ', 'Missing coverage']) {
    if (!rows.length || !(field in totals)) continue;
    const card = node('div', field, $('cards'));
    card.className = 'card';
    node('strong', number.format(totals[field]) + ' ha', card);
  }
  $('chart').replaceChildren();
  rows.slice(0, 10).forEach(([name, values]) => {
    const bar = node('div', undefined, $('chart')); bar.className = 'bar';
    node('span', name, bar);
    const track = node('div', undefined, bar); track.className = 'track';
    node('span', undefined, track).style.width = 100 * values['Total mapped'] / rows[0][1]['Total mapped'] + '%';
    node('span', number.format(values['Total mapped']) + ' ha', bar);
  });
  const matrix = $('matrix');
  matrix.replaceChildren();
  if (result.zone_tables?.length) {
    for (const sheet of result.zone_tables) {
      const section = node('section', undefined, matrix);
      section.className = 'zone-matrix';
      node('h3', sheet.zone.toUpperCase() + ' crop area (ha)', section);
      const scroll = node('div', undefined, section);
      scroll.className = 'matrix';
      const table = node('table', undefined, scroll);
      const thead = node('thead', undefined, table);
      const codes = node('tr', undefined, thead);
      ['Crops', ...sheet.columns].forEach(code => node('th', code, codes).scope = 'col');
      const body = node('tbody', undefined, table);
      sheet.rows.forEach(row => renderZoneRow(body, row));
      renderZoneRow(node('tfoot', undefined, table), sheet.total);
      if (sheet.labels.some(Boolean)) {
        const legend = node('details', undefined, section);
        legend.className = 'zone-legend';
        node('summary', 'Zone legend', legend);
        const definitions = node('dl', undefined, legend);
        sheet.columns.forEach((code, index) => {
          const description = sheet.labels[index];
          if (!description) return;
          const entry = node('div', undefined, definitions);
          node('dt', code, entry);
          node('dd', description, entry);
        });
      }
    }
    if (result.zone_tables.length > 1) {
      node('p', 'Each table summarizes the same crop polygons by a different zoning layer. Adding the totals would count some areas twice.', matrix).className = 'matrix-note';
    }
  } else if (rows.length) {
    const scroll = node('div', undefined, matrix);
    scroll.className = 'matrix';
    const table = node('table', undefined, scroll);
    const head = node('tr', undefined, node('thead', undefined, table));
    ['Crop', ...fields.map(field => field.endsWith('(%)') ? field : field + ' (ha)')].forEach(field => node('th', field, head));
    const body = node('tbody', undefined, table);
    [...rows, ['Total', totals]].forEach(([crop, values]) =>
      renderZoneRow(body, [crop, ...fields.map(field => values[field] || 0)]));
  }
  $('exports').replaceChildren();
  result.exports.forEach(ext => node('a', labels[ext], $('exports')).href = api + '/api/jobs/' + id + '/files/' + ext);
}
async function renderMap(result, id) {
  if (!map || result.map_available === false || result.level === 'Nationwide') return;
  const paths = ['boundary.geojson', 'map.geojson'].map(file => '/api/jobs/' + id + '/files/' + file);
  const [boundary, classified] = await Promise.all(paths.map(path => fetchData(path, undefined, 2)));
  if (previewLayer) previewLayer.remove();
  overlays.forEach(layer => layer.remove());
  overlays = [
    L.geoJSON(boundary, {style: {color: '#fff2bc', weight: 2, fillOpacity: 0}}).addTo(map),
    L.geoJSON(classified, {
      style: f => ({color: result.colors[f.properties.assessment], weight: 1, fillOpacity: .7}),
      onEachFeature: (feature, layer) => layer.bindTooltip(node('span', feature.properties.assessment))
    }).addTo(map)
  ];
  map.fitBounds(overlays[0].getBounds(), {padding: [16, 16]});
  $('legend').replaceChildren();
  classified.features.forEach(feature => {
    const label = feature.properties.assessment;
    const item = node('span', undefined, $('legend'));
    const swatch = node('i', undefined, item);
    swatch.className = 'swatch'; swatch.style.background = result.colors[label];
    item.append(label);
  });
}
$('settings').onsubmit = async event => {
  event.preventDefault();
  if (current) return;
  $('area-totals').hidden = true;
  current = 'starting'; updateAvailability();
  $('settings').classList.add('busy');
  $('settings').inert = true;
  $('job').hidden = false; $('cancel').hidden = true;
  $('status').textContent = 'Connecting to the GIS service…';
  $('job').querySelector('progress').value = 0;
  try {
    await waitForProcessing();
    $('status').textContent = 'Starting assessment…';
    const result = await fetchData('/api/jobs', {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...selection(), focused:true, mode:$('mode').value,
      output:$('settings').querySelector('input[name=output]:checked').value,
      crops:[...$('crops').querySelectorAll('input[value]:checked')].map(box => box.value)})});
    current = result.id; $('cancel').hidden = false;
    let reconnecting = false;
    while (true) {
      let state;
      try {
        state = await fetchData('/api/jobs/' + current, undefined, 3, 15_000);
        reconnecting = false;
      } catch (error) {
        if (error.status === 404) throw new Error('This assessment expired or the GIS service restarted. Generate the output again.');
        if (reconnecting || (error.status && ![502, 503, 504].includes(error.status))) throw error;
        reconnecting = true;
        $('status').textContent = 'Reconnecting to the GIS service…';
        await waitForProcessing();
        continue;
      }
      $('status').textContent = state.stage + ' · ' + state.elapsed + 's';
      $('job').querySelector('progress').value = state.progress;
      if (state.status === 'complete') {
        renderStats(state.result, current);
        try {
          await renderMap(state.result, current);
        } catch {
          $('status').textContent = 'Assessment ready. The map preview could not be loaded.';
        }
        break;
      }
      if (['failed','cancelled'].includes(state.status)) break;
      await new Promise(resolve => setTimeout(resolve, 1300));
    }
  } catch (error) {
    $('status').textContent = error.message;
  } finally {
    current = null; $('settings').inert = false; $('settings').classList.remove('busy'); $('cancel').hidden = true; updateAvailability();
  }
};
$('cancel').onclick = async () => {
  if (!current || current === 'starting') return;
  try { await fetchData('/api/jobs/' + current, {method:'DELETE'}); }
  catch (error) { $('status').textContent = error.message; }
};
init();
