// ==========================================
// НАСТРОЙКИ (ЗАПОЛНИТЬ ПЕРЕД ЗАПУСКОМ)
// ==========================================
const CONFIG = {
  GEMINI_API_KEY: 'ТВОЙ_КЛЮЧ_GEMINI',
  TG_BOT_TOKEN: 'ТВОЙ_ТОКЕН_TELEGRAM_БОТА',
  TG_ADMIN_CHAT_ID: 'ТВОЙ_TELEGRAM_CHAT_ID', // Твой ID в Telegram, куда бот будет писать
  WEBAPP_URL: 'URL_РАЗВЕРНУТОГО_WEB_APP', // Вставишь сюда ссылку после развертывания
  SHEET_QUEUE_NAME: 'Очередь', // Название листа для временных заявок
  SHEET_KP_NAME: 'КП' // Название листа, откуда generateKP берет данные
};

// ==========================================
// 1. ПАРСИНГ ПОЧТЫ (ЗАПУСКАЕТСЯ ПО ТРИГГЕРУ)
// ==========================================
function checkEmails() {
  // Создаем или получаем ярлык для обработанных писем
  const labelName = 'BotProcessed';
  let processedLabel = GmailApp.getUserLabelByName(labelName);
  if (!processedLabel) {
    processedLabel = GmailApp.createLabel(labelName);
  }

  // Ищем непрочитанные письма с нужными темами
  const query = 'is:unread subject:("счет" OR "коммерческое предложение")';
  const threads = GmailApp.search(query, 0, 10); // Берем до 10 писем за раз

  if (threads.length === 0) return;

  const sheetQueue = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.SHEET_QUEUE_NAME);

  for (let i = 0; i < threads.length; i++) {
    const thread = threads[i];
    const messages = thread.getMessages();
    const lastMessage = messages[messages.length - 1]; // Берем последнее письмо

    const clientEmail = lastMessage.getFrom();
    const emailBody = lastMessage.getPlainBody();
    const threadId = thread.getId();

    // Проверяем, есть ли на цепочке ярлык BotProcessed
    const labels = thread.getLabels();
    const hasProcessedLabel = labels.some(label => label.getName() === labelName);

    if (hasProcessedLabel) {
      // Это ответ в уже существующей цепочке
      // Формируем текст для Telegram с скрытым ID цепочки (чтобы можно было ответить из Telegram)
      const maxLen = 3000;
      const truncatedBody = emailBody.length > maxLen ? emailBody.substring(0, maxLen) + '...' : emailBody;

      let tgText = `💬 <b>Новое сообщение по старой заявке:</b>\n`;
      tgText += `📧 От: ${clientEmail}\n\n`;
      tgText += `<i>"${truncatedBody}"</i>\n\n`;
      tgText += `<i>(Ответьте на это сообщение, чтобы отправить ответ клиенту на почту)</i>`;
      tgText += `\n<pre><code class="language-threadId">ThreadID: ${threadId}</code></pre>`; // ID для обратной связи, скрытый в коде

      sendTelegramMessage(tgText);
      thread.markRead();
      continue; // Пропускаем парсинг через Gemini
    }

    try {
      // 1. Отправляем текст в Gemini
      const parsedData = parseWithGemini(emailBody);

      if (!parsedData || !parsedData.items || parsedData.items.length === 0) {
        throw new Error("Gemini не нашел товары в письме.");
      }

      // 2. Формируем текст для Telegram
      let tgText = `🔔 <b>Новая заявка!</b>\n`;
      tgText += `👤 Покупатель: ${parsedData.buyer}\n`;
      tgText += `📧 Email: ${clientEmail}\n\n`;
      tgText += `📦 <b>Товары:</b>\n`;

      parsedData.items.forEach((item, index) => {
        tgText += `${index + 1}) ${item.name} - ${item.qty} шт.\n`;
      });
      tgText += `\n<i>Отправьте цены в ответ (Reply) на это сообщение через запятую (например: 2500, 800)</i>`;

      // 3. Отправляем в Telegram и получаем ID сообщения
      const tgResponse = sendTelegramMessage(tgText);
      const messageId = tgResponse.result.message_id;

      // 4. Сохраняем в лист «Очередь»
      // Колонки: ThreadId | BotMessageId | Buyer | ClientEmail | ItemsJSON | Status
      sheetQueue.appendRow([
        threadId,
        messageId,
        parsedData.buyer,
        clientEmail,
        JSON.stringify(parsedData.items),
        'PENDING'
      ]);

      // 5. Помечаем письмо прочитанным и добавляем ярлык
      thread.markRead();
      thread.addLabel(processedLabel);

    } catch (e) {
      console.error(`Ошибка обработки письма от ${clientEmail}: ${e.message}`);
      sendTelegramMessage(`⚠️ Ошибка при обработке письма от ${clientEmail}:\n${e.message}`);
    }
  }
}

// ==========================================
// 2. ИНТЕГРАЦИЯ С GEMINI
// ==========================================
function parseWithGemini(text) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${CONFIG.GEMINI_API_KEY}`;

  const prompt = `
    Ты ассистент по извлечению данных из писем.
    Твоя задача — найти имя/название компании покупателя и список запрашиваемых товаров.

    Письмо:
    "${text}"
  `;

  const payload = {
    contents: [{
      parts: [{ text: prompt }]
    }],
    generationConfig: {
      // Строго заставляем Gemini вернуть JSON нужного формата (Schema Enforcement)
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          buyer: { type: "STRING" },
          items: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                name: { type: "STRING" },
                qty: { type: "NUMBER" }
              },
              required: ["name", "qty"]
            }
          }
        },
        required: ["buyer", "items"]
      }
    }
  };

  const options = {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch(url, options);
  const result = JSON.parse(response.getContentText());

  if (result.error) {
    throw new Error(result.error.message);
  }

  const jsonString = result.candidates[0].content.parts[0].text;
  return JSON.parse(jsonString);
}

// ==========================================
// 3. TELEGRAM BOT (ВЕБХУК И ОТПРАВКА)
// ==========================================
function sendTelegramMessage(text) {
  const url = `https://api.telegram.org/bot${CONFIG.TG_BOT_TOKEN}/sendMessage`;
  const payload = {
    chat_id: CONFIG.TG_ADMIN_CHAT_ID,
    text: text,
    parse_mode: "HTML"
  };

  const options = {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(payload)
  };

  const response = UrlFetchApp.fetch(url, options);
  return JSON.parse(response.getContentText());
}

// Сюда приходят сообщения от тебя из Telegram
function doPost(e) {
  try {
    const update = JSON.parse(e.postData.contents);

    // Проверяем, что это ответ на сообщение (Reply)
    if (update.message && update.message.text && update.message.reply_to_message) {
      const text = update.message.text;
      const replyToMessage = update.message.reply_to_message;
      const replyToMsgId = replyToMessage.message_id;
      const originalText = replyToMessage.text || "";
      const originalEntities = replyToMessage.entities || [];

      // Проверяем, является ли это ответом на сообщение клиента из цепочки
      // Ищем маркер ThreadID в оригинальном сообщении (который мы спрятали в code блоке)
      const threadIdMatch = originalText.match(/ThreadID:\s*([A-Za-z0-9_-]+)/i);

      if (threadIdMatch) {
        // Это ответ на сообщение клиента
        processClientReply(threadIdMatch[1], text);
      } else {
        // Это ответ на генерацию КП (ввод цен)
        processAdminReply(replyToMsgId, text);
      }
    }
  } catch (err) {
    console.error("Ошибка Webhook:", err);
  }

  // Telegram всегда ждет 200 OK
  return ContentService.createTextOutput("OK");
}

function processClientReply(threadId, replyText) {
  try {
    const thread = GmailApp.getThreadById(threadId);
    if (!thread) {
      sendTelegramMessage("❌ Ошибка: Цепочка писем не найдена.");
      return;
    }

    // Отправляем ответ клиенту
    thread.reply(replyText);
    sendTelegramMessage("✅ Ответ успешно отправлен клиенту на почту!");
  } catch (e) {
    sendTelegramMessage(`❌ Ошибка при отправке ответа: ${e.message}`);
  }
}

function processAdminReply(replyToMsgId, text) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.SHEET_QUEUE_NAME);
  const data = sheet.getDataRange().getValues();

  let rowIndex = -1;
  let requestData = null;

  for (let i = 1; i < data.length; i++) { // Пропускаем заголовки
    if (data[i][1] == replyToMsgId && data[i][5] === 'PENDING') {
      rowIndex = i + 1; // +1 т.к. индексы массивов с 0, а строк с 1
      requestData = {
        threadId: data[i][0],
        buyer: data[i][2],
        email: data[i][3],
        items: JSON.parse(data[i][4])
      };
      break;
    }
  }

  if (!requestData) {
    sendTelegramMessage("❌ Не нашел ожидающую заявку. Возможно, она уже обработана или вы ответили не на то сообщение.");
    return;
  }

  // Парсим цены (через запятую)
  const prices = text.split(',').map(p => parseFloat(p.trim().replace(',', '.')));

  if (prices.some(isNaN)) {
    sendTelegramMessage("❌ Ошибка: В ценах обнаружены буквы или неверный формат. Пришлите только цифры через запятую.");
    return;
  }

  if (prices.length !== requestData.items.length) {
    sendTelegramMessage(`❌ Ошибка: Количество цен (${prices.length}) не совпадает с количеством товаров (${requestData.items.length}).`);
    return;
  }

  // Считаем суммы
  requestData.items.forEach((item, index) => {
    item.price = prices[index];
    item.sum = item.qty * item.price;
  });

  // Записываем на лист "КП" для генерации
  prepareAndGenerateKP(requestData);

  // Помечаем заявку завершенной
  sheet.getRange(rowIndex, 6).setValue('DONE');
  sendTelegramMessage(`✅ КП для ${requestData.buyer} успешно сгенерировано!`);
}

// ==========================================
// 4. ПОДГОТОВКА ДАННЫХ И ВЫЗОВ ТВОЕЙ ФУНКЦИИ
// ==========================================
function prepareAndGenerateKP(requestData) {
  const sheetKP = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.SHEET_KP_NAME);

  // Пример: Пишем имя и email (настрой ячейки под свой шаблон)
  sheetKP.getRange('B1').setValue(requestData.buyer);
  sheetKP.getRange('B2').setValue(requestData.email);

  // Очистка старых данных товаров (ОПЦИОНАЛЬНО, раскомментируй и настрой под себя)
  // sheetKP.getRange('A5:D50').clearContent();

  // Пишем товары построчно (например, начиная с 5-й строки)
  let startRow = 5;
  requestData.items.forEach((item) => {
    sheetKP.getRange(startRow, 1).setValue(item.name);
    sheetKP.getRange(startRow, 2).setValue(item.qty);
    sheetKP.getRange(startRow, 3).setValue(item.price);
    sheetKP.getRange(startRow, 4).setValue(item.sum);
    startRow++;
  });

  // ВЫЗЫВАЕМ ТВОЮ ФУНКЦИЮ
  if (typeof generateKP === "function") {
    generateKP();
  } else {
    sendTelegramMessage("⚠️ Ошибка: Функция generateKP не найдена в проекте.");
  }
}

// ==========================================
// 5. УТИЛИТА: ПРИВЯЗКА TELEGRAM ВЕБХУКА
// ==========================================
// Запустить вручную ОДИН РАЗ после публикации Web App
function setWebhook() {
  const url = `https://api.telegram.org/bot${CONFIG.TG_BOT_TOKEN}/setWebhook?url=${CONFIG.WEBAPP_URL}`;
  const response = UrlFetchApp.fetch(url);
  console.log(response.getContentText());
}
