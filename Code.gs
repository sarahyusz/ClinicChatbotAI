const MODEL_NAME = 'gemini-3.8-flash';
const FAQ_SHEET_NAME = 'FAQ';
const BOOKING_SHEET_NAME = 'Temu Janji';

function doGet() { //opens chat webpage when link is clicked
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('Vista Medical Group Chatbot')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function getApiKey_() {
  const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!key) {
    throw new Error('Missing GEMINI_API_KEY in Script Properties.');
  }
  return key;
}

function readFaqRows_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(FAQ_SHEET_NAME);
  if (!sheet) {
    throw new Error('Tab "' + FAQ_SHEET_NAME + '" not found in Google Sheet.');
  }

  const values = sheet.getDataRange().getValues();
  if (values.length <= 1) {
    return [];
  }

  const headers = values[0].map(function(h) {
    return String(h || '').trim();
  });

  const rows = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const hasContent = row.some(function(cell) {
      return String(cell || '').trim() !== '';
    });
    if (!hasContent) continue;

    const item = { rowNumber: i + 1 };
    for (let j = 0; j < headers.length; j++) {
      const key = headers[j] || ('Column_' + (j + 1));
      item[key] = String(row[j] || '').trim();
    }
    rows.push(item);
  }
  return rows;
}

function saveAppointment_(booking) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(BOOKING_SHEET_NAME);
  if (!sheet) {
    throw new Error('Tab "' + BOOKING_SHEET_NAME + '" not found in Google Sheet.');
  }

  const masaMasuk = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone() || 'Asia/Kuala_Lumpur',
    'yyyy-MM-dd HH:mm:ss'
  );
  const nama = String(booking.nama || '').trim();
  const telefon = String(booking.telefon || '').trim();
  const cawangan = String(booking.cawangan || '').trim();
  const servis = String(booking.servis || '').trim();
  const tarikh = String(booking.tarikh || '').trim();
  const status = 'Menunggu Pengesahan';

  if (!nama || !telefon || !cawangan || !servis || !tarikh) {
    return {
      saved: false,
      error: 'Incomplete appointment fields.'
    };
  }

  sheet.appendRow([masaMasuk, nama, telefon, cawangan, servis, tarikh, status]);
  return {
    saved: true,
    booking: { masaMasuk: masaMasuk, nama: nama, telefon: telefon, cawangan: cawangan, servis: servis, tarikh: tarikh, status: status }
  };
}

function callGemini_(promptText) {
  const apiKey = getApiKey_();
  const url =
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(MODEL_NAME) +
    ':generateContent?key=' +
    encodeURIComponent(apiKey);

  const payload = {
    contents: [
      {
        role: 'user',
        parts: [{ text: promptText }]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json'
    }
  };

  const options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch(url, options);
  const statusCode = response.getResponseCode();
  const bodyText = response.getContentText();

  if (statusCode === 429) {
    throw new Error('Rate limit reached (429). Please wait a moment and try again.');
  }
  if (statusCode === 503 || statusCode >= 500) {
    throw new Error('AI service temporarily busy (' + statusCode + '). Please try again.');
  }
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error('Gemini API error (' + statusCode + '): ' + bodyText);
  }

  const parsed = JSON.parse(bodyText);
  const candidate = parsed.candidates && parsed.candidates[0];
  const part = candidate && candidate.content && candidate.content.parts && candidate.content.parts[0];
  const rawText = part && part.text ? part.text : '';

  if (!rawText) {
    throw new Error('Empty response from Gemini.');
  }

  return JSON.parse(rawText);
}

function handleChatMessage(history, userMessage) {
  try {
    const cleanMessage = String(userMessage || '').trim();
    if (!cleanMessage) {
      return { reply: 'Sila masukkan mesej anda.', bookingSaved: false };
    }

    const faqRows = readFaqRows_();
    const safeHistory = Array.isArray(history) ? history.slice(-6) : [];

    const systemInstructions = [
      'Anda ialah pembantu AI untuk klinik rekaan Vista Medical Group.',
      'Patuhi semua peraturan ini dengan ketat:',
      '1. Jawab soalan berdasarkan data FAQ yang diberikan sahaja, dan sertakan sumbernya (contoh: Sumber: FAQ baris X).',
      '2. Jika jawapan tiada dalam FAQ, katakan dengan jelas bahawa maklumat tiada dalam FAQ. Jangan reka jawapan.',
      '3. JANGAN beri diagnosis, cadangan ubat, atau dos. Ikut arahan kecemasan dalam FAQ jika berkaitan.',
      '4. Gunakan konteks perbualan sebelumnya. Jika pengguna bertanya tentang waktu operasi/harga/servis menggunakan kata ganti ("nya", "di situ") selepas cawangan yang tiada dalam FAQ disebut (contoh: Temerloh), nyatakan dengan jelas bahawa cawangan tersebut tiada/tiada waktu operasi, kemudian beri maklumat untuk cawangan yang wujud sahaja (contoh: Shah Alam dan Klang). Peraturan ini digunakan untuk seluruh context perbualan',
      '5. Jika pengguna mahu menempah temu janji, kumpulkan 5 maklumat: nama, telefon, cawangan, servis, tarikh.',
      '   Hanya set ready_to_save = true apabila kelima-lima maklumat sudah jelas dan lengkap daripada perbualan.',
      'Kembalikan HANYA JSON sah dengan format:',
      '{',
      '  "reply": "jawapan dalam Bahasa yang ditanyakan dengan sopan dan jelas",',
      '  "ready_to_save": false,',
      '  "booking": { "nama": "", "telefon": "", "cawangan": "", "servis": "", "tarikh": "" }',
      '}',
      '6. Jika pengguna mahu menukar atau mengemas kini temu janji yang SUDAH disimpan dalam perbualan ini, jangan set ready_to_save = true. Maklumkan dengan sopan bahawa kemas kini temu janji belum disokong melalui chatbot dan minta pengguna hubungi klinik.'
    ].join('\n');

    const promptText = [
      systemInstructions,
      '',
      'DATA FAQ TERKINI (JSON):',
      JSON.stringify(faqRows),
      '',
      'SEJARAH PERBUALAN (JSON):',
      JSON.stringify(safeHistory),
      '',
      'MESEJ TERKINI PENGGUNA:',
      cleanMessage
    ].join('\n');

    const aiResult = callGemini_(promptText);
    let reply = String(aiResult.reply || '').trim() || 'Maaf, tiada jawapan dapat dijana.';
    let bookingSaved = false;

    if (aiResult.ready_to_save && aiResult.booking) {
      const saveResult = saveAppointment_(aiResult.booking);
      if (saveResult.saved) {
        bookingSaved = true;
        reply += '\n\n(Rekod temu janji telah disimpan ke tab Temu Janji.)';
      }
    }

    return {
      reply: reply,
      bookingSaved: bookingSaved
    };
  } catch (err) {
    return {
      reply: 'Maaf, berlaku masalah teknikal: ' + err.message,
      bookingSaved: false
    };
  }
}

function testBackendSetup() {
  const keyOk = Boolean(getApiKey_());
  const faqRows = readFaqRows_();
  Logger.log('API key loaded: ' + keyOk);
  Logger.log('FAQ rows count: ' + faqRows.length);
}
