export interface ParsedCsv {
  headers: string[];
  rows: string[][];
}

/**
 * Small RFC 4180 CSV parser: handles a UTF-8 BOM, CRLF/LF line endings, quoted
 * fields with commas, quotes and newlines, and skips blank trailing lines.
 */
export function parseCsv(input: string): ParsedCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;

  const endField = () => {
    record.push(field);
    field = '';
    fieldStarted = false;
  };
  const endRecord = () => {
    endField();
    records.push(record);
    record = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (char === ',') {
      endField();
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      endRecord();
    } else {
      field += char;
      fieldStarted = true;
    }
  }

  if (field !== '' || record.length > 0) endRecord();

  const nonEmpty = records.filter((row) => row.some((value) => value.trim() !== ''));
  const headerRow = nonEmpty.shift();
  if (!headerRow) throw new Error('CSV is empty');

  const headers = headerRow.map((header) => header.trim());
  const seen = new Set<string>();
  for (const header of headers) {
    if (seen.has(header)) throw new Error(`CSV has duplicate column "${header}"`);
    seen.add(header);
  }

  const rows = nonEmpty.map((row, index) => {
    if (row.length !== headers.length) {
      throw new Error(
        `CSV row ${index + 2} has ${row.length} columns, expected ${headers.length}`,
      );
    }
    return row;
  });

  return { headers, rows };
}

export function parseCsvObjects(input: string): Record<string, string>[] {
  const { headers, rows } = parseCsv(input);
  return rows.map((row) => {
    const object: Record<string, string> = {};
    headers.forEach((header, index) => {
      object[header] = row[index] ?? '';
    });
    return object;
  });
}
