// Reads a receipt photo or PDF and returns the fields to confirm.
// Default: Tesseract on the server (free, like TripJournal). If ANTHROPIC_API_KEY
// is set and RECEIPT_READER is not "tesseract", Claude is used instead.
import fs from 'node:fs';
import { readWithTesseract, tesseractAvailable } from './ocr.js';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { config } from './config.js';

const ReceiptSchema = z.object({
  vendor: z.string().nullable().describe('Store or business name'),
  date: z.string().nullable().describe('Purchase date as YYYY-MM-DD'),
  total: z.number().nullable().describe('Total paid, in dollars'),
  tax: z.number().nullable().describe('HST/GST/PST included in the total, in dollars'),
  category: z.enum(['car', 'medical', 'dental', 'optometry', 'phone', 'tuition', 'unknown']),
  car_type: z.enum(['Fuel', 'Maintenance', 'Lease', 'Insurance', 'Parking', 'Licence', 'Interest', 'Other']).nullable()
    .describe('Only when category is car'),
  detail: z.string().nullable().describe('A few words on what was bought, e.g. "Fuel, 52.1 L" or "Eye exam and glasses"'),
  months_full_time: z.number().nullable().describe('Tuition slips (T2202) only: months full-time'),
  months_part_time: z.number().nullable().describe('Tuition slips (T2202) only: months part-time')
});

const PROMPT = `This is a receipt, bill or slip from a Canadian family. Read it and fill in the fields.
Categories: car (fuel, maintenance, car lease, car insurance, parking, licence/registration, car washes),
medical (pharmacy, prescriptions, physio, medical devices), dental, optometry (eye exams, glasses, contacts),
phone (cell phone plan bill), tuition (T2202 slip or tuition receipt). Use "unknown" if none fit.
Use null for anything you cannot read. Amounts are plain numbers without $.`;

let client = null;
const useClaude = () => Boolean(config.anthropicKey) && config.receiptReader !== 'tesseract';
let tessOk = false;
tesseractAvailable().then((v) => { tessOk = v; });
export const receiptReaderReady = () => useClaude() || tessOk;
export const receiptReaderName = () => (useClaude() ? 'claude' : tessOk ? 'tesseract' : 'none');

export async function readReceipt(filePath, mime) {
  if (!useClaude()) return readWithTesseract(filePath, mime);
  return readWithClaude(filePath, mime);
}

async function readWithClaude(filePath, mime) {
  client ??= new Anthropic({ apiKey: config.anthropicKey });
  const data = fs.readFileSync(filePath).toString('base64');
  const block = mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: mime, data } };

  const response = await client.messages.parse({
    model: config.receiptModel,
    max_tokens: 4000,
    output_config: { effort: 'low', format: zodOutputFormat(ReceiptSchema) },
    messages: [{ role: 'user', content: [block, { type: 'text', text: PROMPT }] }]
  });
  if (response.stop_reason === 'refusal' || !response.parsed_output) {
    throw new Error('The receipt could not be read. Please type the details in.');
  }
  return response.parsed_output;
}
