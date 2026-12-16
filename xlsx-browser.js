// Browser & Node-compatible zero-dependency CSV and native OpenXML (.xlsx) builders.

const encoder = new TextEncoder();

function escapeCsvCell(value) {
    if (value === null || value === undefined) return '';
    const str = String(value);
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

export function buildCsvString(rows) {
    if (!rows || rows.length === 0) {
        return '\uFEFFNo,Step,Action,Base URL,Method,Full URL,Status\n';
    }
    const headers = Object.keys(rows[0]);
    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const row of rows) {
        lines.push(headers.map(h => escapeCsvCell(row[h])).join(','));
    }
    return `\uFEFF${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Native OpenXML (.xlsx) Builder (Web Streams deflate-raw with STORE fallback)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

async function compressDeflateRaw(bytes) {
    if (typeof CompressionStream === 'undefined') {
        return { data: bytes, method: 0 };
    }
    try {
        const stream = new CompressionStream('deflate-raw');
        const writer = stream.writable.getWriter();
        const writeDone = writer.write(bytes).then(() => writer.close());
        const reader = stream.readable.getReader();
        const chunks = [];
        let total = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            total += value.length;
        }
        await writeDone;
        const out = new Uint8Array(total);
        let pos = 0;
        for (const c of chunks) {
            out.set(c, pos);
            pos += c.length;
        }
        return { data: out, method: 8 };
    } catch {
        return { data: bytes, method: 0 };
    }
}

function concatUint8Arrays(parts) {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const p of parts) {
        out.set(p, pos);
        pos += p.length;
    }
    return out;
}

async function buildZipBytes(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const { name, content } of entries) {
        const nameBytes = encoder.encode(name);
        const rawBytes = content instanceof Uint8Array ? content : encoder.encode(content);
        const checksum = crc32(rawBytes);
        const { data: compBytes, method } = await compressDeflateRaw(rawBytes);

        const localHeader = new Uint8Array(30);
        const lv = new DataView(localHeader.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true);
        lv.setUint16(8, method, true);
        lv.setUint16(10, 0, true);
        lv.setUint16(12, 0x5421, true);
        lv.setUint32(14, checksum, true);
        lv.setUint32(18, compBytes.length, true);
        lv.setUint32(22, rawBytes.length, true);
        lv.setUint16(26, nameBytes.length, true);
        lv.setUint16(28, 0, true);

        localParts.push(localHeader, nameBytes, compBytes);

        const centralHeader = new Uint8Array(46);
        const cv = new DataView(centralHeader.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, method, true);
        cv.setUint16(12, 0, true);
        cv.setUint16(14, 0x5421, true);
        cv.setUint32(16, checksum, true);
        cv.setUint32(20, compBytes.length, true);
        cv.setUint32(24, rawBytes.length, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint16(30, 0, true);
        cv.setUint16(32, 0, true);
        cv.setUint16(34, 0, true);
        cv.setUint16(36, 0, true);
        cv.setUint32(38, 0, true);
        cv.setUint32(42, offset, true);

        centralParts.push(centralHeader, nameBytes);
        offset += localHeader.length + nameBytes.length + compBytes.length;
    }

    const centralDir = concatUint8Arrays(centralParts);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralDir.length, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return concatUint8Arrays([...localParts, centralDir, eocd]);
}

function escapeXml(value) {
    // eslint-disable-next-line no-control-regex
    const clean = String(value ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
    return clean
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function colIndexToLetter(index) {
    let col = '';
    let n = index + 1;
    while (n > 0) {
        const rem = (n - 1) % 26;
        col = String.fromCharCode(65 + rem) + col;
        n = Math.floor((n - 1) / 26);
    }
    return col;
}

function sanitizeSheetName(name, fallbackIndex) {
    const clean = String(name || `Sheet${fallbackIndex}`)
        .replace(/[\\/?*[\]:]/g, ' ')
        .trim()
        .slice(0, 31);
    return clean || `Sheet${fallbackIndex}`;
}

function buildWorksheetXml(rows) {
    const safeRows =
        rows && rows.length > 0
            ? rows
            : [{ Info: 'Tidak ada endpoint yang tercatat pada sesi ini.' }];

    const headers = Object.keys(safeRows[0]);
    const colWidths = headers.map(h => Math.min(60, Math.max(10, h.length + 4)));

    for (const row of safeRows) {
        headers.forEach((h, colIdx) => {
            const len = String(row[h] ?? '').length + 2;
            const maxCap = h === 'Full URL' || h === 'Endpoint Path' ? 68 : 44;
            if (len > colWidths[colIdx]) {
                colWidths[colIdx] = Math.min(maxCap, len);
            }
        });
    }

    const colsXml = colWidths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join('');

    const rowXmlParts = [];

    const headerCells = headers
        .map((h, colIdx) => {
            const ref = `${colIndexToLetter(colIdx)}1`;
            return `<c r="${ref}" t="inlineStr" s="1"><is><t>${escapeXml(h)}</t></is></c>`;
        })
        .join('');
    rowXmlParts.push(`<row r="1" ht="22" customHeight="1">${headerCells}</row>`);

    safeRows.forEach((row, rowIdx) => {
        const excelRow = rowIdx + 2;
        const cells = headers
            .map((h, colIdx) => {
                const ref = `${colIndexToLetter(colIdx)}${excelRow}`;
                const val = row[h];
                if (typeof val === 'number' && Number.isFinite(val)) {
                    return `<c r="${ref}" s="2"><v>${val}</v></c>`;
                }
                const str = val === null || val === undefined ? '' : String(val);
                return `<c r="${ref}" t="inlineStr" s="2"><is><t xml:space="preserve">${escapeXml(str)}</t></is></c>`;
            })
            .join('');
        rowXmlParts.push(`<row r="${excelRow}">${cells}</row>`);
    });

    const lastCol = colIndexToLetter(headers.length - 1);
    const lastRow = safeRows.length + 1;
    const rangeRef = `A1:${lastCol}${lastRow}`;

    return [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
        `<dimension ref="${rangeRef}"/>`,
        '<sheetViews><sheetView workbookViewId="0">',
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>',
        '</sheetView></sheetViews>',
        '<sheetFormatPr defaultRowHeight="18"/>',
        `<cols>${colsXml}</cols>`,
        `<sheetData>${rowXmlParts.join('')}</sheetData>`,
        `<autoFilter ref="${rangeRef}"/>`,
        '</worksheet>'
    ].join('');
}

const STYLES_XML = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<fonts count="2">',
    '<font><sz val="11"/><name val="Calibri"/></font>',
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>',
    '</fonts>',
    '<fills count="3">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/><bgColor indexed="64"/></patternFill></fill>',
    '</fills>',
    '<borders count="2">',
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    '<border>',
    '<left style="thin"><color rgb="FFD9D9D9"/></left>',
    '<right style="thin"><color rgb="FFD9D9D9"/></right>',
    '<top style="thin"><color rgb="FFD9D9D9"/></top>',
    '<bottom style="thin"><color rgb="FFD9D9D9"/></bottom>',
    '<diagonal/>',
    '</border>',
    '</borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="3">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    '</cellXfs>',
    '</styleSheet>'
].join('');

export async function buildXlsxBytes(sheets) {
    const normalizedSheets = sheets.map((s, idx) => ({
        name: sanitizeSheetName(s.name, idx + 1),
        rows: s.rows || []
    }));

    const sheetOverrides = normalizedSheets
        .map(
            (_, idx) =>
                `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join('');

    const contentTypesXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
        '<Default Extension="xml" ContentType="application/xml"/>',
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
        sheetOverrides,
        '</Types>'
    ].join('');

    const rootRelsXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
        '</Relationships>'
    ].join('');

    const workbookSheetsXml = normalizedSheets
        .map(
            (s, idx) =>
                `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
        )
        .join('');

    const workbookXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
        `<sheets>${workbookSheetsXml}</sheets>`,
        '</workbook>'
    ].join('');

    const workbookRelsParts = normalizedSheets.map(
        (_, idx) =>
            `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
    );
    workbookRelsParts.push(
        `<Relationship Id="rId${normalizedSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    );

    const workbookRelsXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        workbookRelsParts.join(''),
        '</Relationships>'
    ].join('');

    const entries = [
        { name: '[Content_Types].xml', content: contentTypesXml },
        { name: '_rels/.rels', content: rootRelsXml },
        { name: 'xl/workbook.xml', content: workbookXml },
        { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
        { name: 'xl/styles.xml', content: STYLES_XML },
        ...normalizedSheets.map((s, idx) => ({
            name: `xl/worksheets/sheet${idx + 1}.xml`,
            content: buildWorksheetXml(s.rows)
        }))
    ];

    return buildZipBytes(entries);
}
