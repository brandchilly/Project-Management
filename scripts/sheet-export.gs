// BrandChilly PMS: sheet task import, step B1. READ-ONLY for the spreadsheet.
//
// Run it in its OWN project, so no existing script attached to the sheet is touched:
//   1. script.google.com > New project. Replace the editor's contents with this file.
//   2. Put the Operations Tracker's ID in SHEET_ID below (the part of the sheet's URL
//      between /d/ and /edit).
//   3. Left panel: Services + > Google Sheets API > Add (reads hidden rows/columns in one call).
//   4. Save, pick exportForPms in the toolbar and Run (allow access when asked).
// It writes one CSV to your Drive's top folder and logs its name. Download it, save it as
// supabase/setup/sheet_export.csv (git-ignored) and don't paste it into chat.
const SHEET_ID = '1_0semoQPSvGJJ0wqyy8navjC4hGIc-lczjX33q16Yjo';
//
// One line per non-empty cell of every tab, hidden rows and columns included:
//   tab, row, col     where the cell is (row 1 = the first row of the tab)
//   shown             the text exactly as the sheet displays it
//   date_value        for a real date cell, its full date (yyyy-MM-dd), so "17-Nov" keeps its year
//   link              every link in the cell (link, partial links, =HYPERLINK), joined with " | "
//   note              the cell's note
//   struck            true if the text is struck through
//   row_hidden, col_hidden

function exportForPms() {
  if (!SHEET_ID) throw new Error('Put the Operations Tracker ID in SHEET_ID first.');
  if (typeof Sheets === 'undefined') throw new Error('Add the Google Sheets API service first (Services +).');
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const tz = ss.getSpreadsheetTimeZone();
  const hidden = hiddenRowsAndColumns(SHEET_ID);
  const out = [['tab', 'row', 'col', 'shown', 'date_value', 'link', 'note', 'struck', 'row_hidden', 'col_hidden']];

  for (const sh of ss.getSheets()) {
    const range = sh.getDataRange();
    const shown = range.getDisplayValues();
    const raw = range.getValues();
    const rich = range.getRichTextValues();
    const formulas = range.getFormulas();
    const notes = range.getNotes();
    const lines = range.getFontLines();
    const h = hidden[sh.getSheetId()];
    if (!h) throw new Error('No hidden-row info for tab ' + sh.getName());
    const before = out.length;

    for (let r = 0; r < shown.length; r++) {
      const cells = [];
      for (let c = 0; c < shown[r].length; c++) {
        const link = linksOf(rich[r][c], formulas[r][c]);
        if (!shown[r][c] && !link && !notes[r][c]) continue;
        const v = raw[r][c];
        cells.push([
          sh.getName(), r + 1, columnLetter(c + 1), shown[r][c],
          v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : '',
          link, notes[r][c], lines[r][c] === 'line-through', !!h.rows[r], !!h.cols[c],
        ]);
      }
      out.push(...cells);
    }
    Logger.log(sh.getName() + ': ' + shown.length + ' rows, ' + (out.length - before) + ' cells');
  }

  const name = 'pms_sheet_export_' + Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd_HHmm') + '.csv';
  DriveApp.createFile(name, toCsv(out), MimeType.CSV);
  Logger.log('Saved ' + name + ' (' + (out.length - 1) + ' cells) to your Drive.');
}

// Hidden rows and columns of every tab in one request; asking per row takes ~0.3 s each.
function hiddenRowsAndColumns(id) {
  const res = Sheets.Spreadsheets.get(id, {
    fields: 'sheets(properties(sheetId),data(rowMetadata(hiddenByUser,hiddenByFilter),columnMetadata(hiddenByUser)))',
  });
  const map = {};
  for (const s of res.sheets) {
    const d = (s.data && s.data[0]) || {};
    if (!d.rowMetadata) continue; // reported as missing by the caller, never guessed as "visible"
    map[s.properties.sheetId] = {
      rows: d.rowMetadata.map((m) => !!(m.hiddenByUser || m.hiddenByFilter)),
      cols: (d.columnMetadata || []).map((m) => !!m.hiddenByUser),
    };
  }
  return map;
}

function linksOf(richText, formula) {
  const links = [];
  if (richText) {
    if (richText.getLinkUrl()) links.push(richText.getLinkUrl());
    for (const run of richText.getRuns()) {
      const url = run.getLinkUrl();
      if (url && links.indexOf(url) < 0) links.push(url);
    }
  }
  const m = /HYPERLINK\(\s*"([^"]+)"/i.exec(formula || '');
  if (m && links.indexOf(m[1]) < 0) links.push(m[1]);
  return links.join(' | ');
}

function columnLetter(n) {
  let s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function toCsv(rows) {
  return rows
    .map((row) => row.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(','))
    .join('\r\n');
}
