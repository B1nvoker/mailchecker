# Google Apps Script Email to KP Automation

This repository contains Google Apps Script (`Code.gs`) that automates processing incoming emails, extracting data using Google Gemini API, confirming prices via Telegram, and generating PDF documents.

## Step-by-Step Setup Instructions

### Step 1: Prepare the Google Spreadsheet
1. Open your Google Spreadsheet (where your `generateKP()` function already exists).
2. Create a new sheet named exactly **Очередь** (Queue).
3. In the first row of the "Очередь" sheet, write the following headers: `ThreadId`, `BotMessageId`, `Buyer`, `ClientEmail`, `ItemsJSON`, `Status`.
4. Ensure your **КП** sheet is set up so that variables are written into the correct cells (adjust the `prepareAndGenerateKP()` function in `Code.gs` if necessary).

### Step 2: Get API Keys
**Gemini API:**
1. Go to [Google AI Studio](https://aistudio.google.com/app/apikey).
2. Click "Create API Key" and copy the generated key.

**Telegram Bot:**
1. Open Telegram and search for the bot **@BotFather**.
2. Send `/newbot`, choose a name and username for your bot.
3. Copy the given **Token**.
4. Find out your `Chat ID`: search for **@userinfobot** or **@GetIDs Bot** in Telegram, press Start, and it will send you your ID (numbers only).

### Step 3: Configure Apps Script Code
1. In your Spreadsheet, click **Extensions -> Apps Script**.
2. Copy the contents of `Code.gs` from this repository and paste it into your script editor.
3. In the `CONFIG` block at the very top, replace `ТВОЙ_КЛЮЧ_GEMINI`, `ТВОЙ_ТОКЕН_TELEGRAM_БОТА`, and `ТВОЙ_TELEGRAM_CHAT_ID` with the data you obtained.
4. Save the file.

### Step 4: Deploy Web Application (VERY IMPORTANT)
To allow Telegram to send webhook updates to your script:
1. In the top right corner of the script editor, click the blue **Deploy** button -> **New deployment**.
2. Click the gear icon next to "Select type" and choose **Web app**.
3. Description: "v1".
4. Execute as: **Me**.
5. Who has access: **Anyone** *(This is mandatory so Telegram servers can reach your script!)*.
6. Click **Deploy** and grant necessary permissions (Advanced -> Go to script).
7. Copy the **Web app URL**.

### Step 5: Bind Webhook
1. Paste the copied URL into the variable `CONFIG.WEBAPP_URL = 'YOUR_LINK_HERE';` inside `Code.gs` and **SAVE** the script.
2. At the top of the script editor, select the function **setWebhook** (instead of `checkEmails`) and click **Run**.
3. In the execution log below, you should see: `{"ok":true,"result":true,"description":"Webhook was set"}`.

### Step 6: Set up the Time Trigger
1. In the left menu of Apps Script, click the alarm clock icon (**Triggers**).
2. Click the blue **Add Trigger** button.
3. Settings:
   - Choose which function to run: **checkEmails**
   - Select event source: **Time-driven**
   - Select type of time based trigger: **Minutes timer**
   - Select minute interval: **Every 15 minutes**
4. Click **Save**.

## Gemini Prompt Details

The system uses Gemini's **Schema Enforcement** (`responseSchema` in `generationConfig`) to ensure the response is strictly JSON.

The basic prompt used is:
```text
Ты ассистент по извлечению данных из писем.
Твоя задача — найти имя/название компании покупателя и список запрашиваемых товаров.

Письмо:
"{text}"
```

By enforcing the `application/json` response MIME type and a strict schema defining `buyer` (string) and `items` (array of objects with `name` and `qty`), the API guarantees clean JSON output without markdown or extra text.
