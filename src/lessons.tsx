// What each person practises. A step points at one thing on the screen; the guide in practice.tsx finds it by the words written on it.
import type { PracticePerson } from '../shared/domain.ts';

export interface Step {
  /** What to do, in plain words. */
  say: string;
  /** What to point at: one of these. Labels are the English sentences of the screen; `open` is the name of a sample record. */
  press?: string; open?: string; menu?: string; field?: string; choose?: string; panel?: string; css?: string;
  vars?: Record<string, string>;
  /** For `css`: it is pressed. */
  click?: true;
  /** Only shown, not pressed. */
  look?: true;
  /** Done when something was picked from a list, not when it was typed. */
  pick?: true;
  /** Something to type. It is shown under the sentence. */
  eg?: string;
  /** Done only when this was saved. */
  saved?: RegExp;
  /** Happens in the window that an earlier step opened. */
  in?: true;
  /** Not done while this is still on the page. */
  until?: string;
  /** Left out when it is not on the screen. */
  optional?: true;
}
export interface Lesson { key: string; title: string; steps: Step[] }

const START: Lesson = { key: 'start', title: 'Find your way around', steps: [
  { panel: 'Waiting for you', optional: true, say: 'This is the work that waits for you. Start every day here, and press a row to open it.' },
  { css: '.feed-panel', say: 'What others did, and what they ask you, shows here.' },
  { menu: '/jobs', say: 'Every order that is being made is a job. Open the jobs.' },
  { css: '.board', say: 'Each column is a stage. A job moves from left to right, from design until the customer takes it.' },
  { menu: '/notifications', say: 'The red number tells you how many new messages you have. Open them.' },
  { css: '.page', say: 'Everything you were told stays here, also after you have read it.' },
  { menu: '/', say: 'This brings you back to the start from anywhere.' },
] };

export const LESSONS: Record<PracticePerson, Lesson[]> = {
  meron: [START,
    { key: 'telegram', title: 'Answer a customer on Telegram', steps: [
      { menu: '/telegram', say: 'Customers who write to the company on Telegram are all here. Open it.' },
      { css: '.tg-row', click: true, say: 'The red time says how long the customer waits. Press the chat to read it.' },
      { css: '.tg-ready button', click: true, say: 'Press this greeting. It is a text that is ready, and you can always write your own words instead.' },
      { css: '.tg-write .go', click: true, saved: /^POST \/telegram\/\d+\/messages$/, say: 'Read it, change the words if you like, and press the arrow to send it.' },
      { css: '.tg-messages', say: 'Your answer is on the right, and the customer’s words are on the left. This customer is invented and answers by itself.' },
    ] },
    { key: 'request', title: 'A customer asks for printing', steps: [
      { menu: '/opportunities', say: 'What a customer asks for starts as an opportunity. Open the opportunities.' },
      { press: 'New opportunity', say: 'Press here to write down a new request.' },
      { field: 'Customer', pick: true, eg: 'Tana', say: 'Type the start of the name, then press the customer in the list.' },
      { field: 'Title', eg: 'Flyers for the opening', say: 'Give the work a short name that everybody understands.' },
      { field: 'Description', eg: 'A5 flyers, two sides', say: 'Write what is printed, or press a product in the list.' },
      { field: 'Quantity', eg: '500', say: 'Write how many pieces the customer wants.' },
      { css: '.spec-editor', until: '.spec-editor[data-missing]', optional: true, say: 'The product has its own questions. Press one answer for each, or “Not decided yet” when the customer does not know.' },
      { field: 'What the customer wants', eg: 'Red and white, needed before the holiday', say: 'Write everything the customer told you. The sales manager and the designer read this.' },
      { press: 'Save opportunity', saved: /^POST \/opportunities$/, say: 'Save it. The sales manager is told at once and sets the price.' },
      { css: '.page', say: 'You never write the price yourself. When it is ready, you get a message.' },
    ] },
    { key: 'proforma', title: 'Make and send a proforma', steps: [
      { menu: '/opportunities', say: 'Open the opportunities.' },
      { open: 'Mugs for the harvest festival', say: 'The price of this one is ready. Open it.' },
      { press: 'Make the proforma', saved: /^POST \/opportunities\/\d+\/proforma$/, say: 'One press makes the proforma. Nothing has to be typed again.' },
      { press: 'Send to customer', say: 'Now it goes to the customer. Press here.' },
      { css: 'a[href^="https://wa.me"]', look: true, in: true, say: 'The message is written already. This opens it in WhatsApp; you press send yourself.' },
      { press: 'Mark as sent to customer', in: true, saved: /^POST \/proformas\/\d+\/status$/, say: 'Press this after you have sent it. Then everybody sees that you wait for the answer.' },
      { press: 'Download PDF', look: true, say: 'This saves the paper as a PDF, so you can send it on WhatsApp or Telegram.' },
      { press: 'View the paper', look: true, say: 'And this shows the paper as the customer sees it.' },
    ] },
    { key: 'accept', title: 'The customer says yes', steps: [
      { menu: '/proformas', say: 'Open the proformas.' },
      { open: 'Report card printing', say: 'The customer called and agreed to this one. Open it.' },
      { press: 'Customer approved', say: 'Press this when the customer has agreed.' },
      { field: 'Due date', in: true, say: 'Check the day on which the work must be finished. You can change it.' },
      { field: 'Instructions for the workshop', in: true, eg: 'Pack them for each class', say: 'Write what the designer and the printer must know.' },
      { press: 'Accept and open job', in: true, saved: /^POST \/proformas\/\d+\/accept$/, say: 'This opens the job, and the workshop sees it at once.' },
      { css: '.page', say: 'The proforma has become a job. From here you follow it until the customer takes it.' },
    ] },
    { key: 'approval', title: 'The customer checks the design', steps: [
      { menu: '/jobs', say: 'Open the jobs.' },
      { open: 'New logo and packaging design', say: 'The design of this job is finished and the customer has seen it. Open it.' },
      { press: 'Customer wants changes', look: true, say: 'If the customer wants something else, press this and write what to change.' },
      { press: 'Customer approved', say: 'This customer is happy with it. Press here.' },
      { field: 'How the customer approved', in: true, eg: 'WhatsApp, today at 10:30', say: 'Write how the customer said yes. It protects you if there is a quarrel later.' },
      { press: 'Yes, the customer approved', in: true, saved: /^POST \/jobs\/\d+\/stage$/, say: 'Now the job goes to printing.' },
    ] },
    { key: 'payment', title: 'A customer pays', steps: [
      { menu: '/jobs', say: 'Open the jobs.' },
      { open: 'Window stickers', say: 'This customer brings money today. Open the job.' },
      { press: 'Record payment', say: 'Press here when you take money.' },
      { field: 'Amount (birr)', in: true, eg: '2000', say: 'Write exactly what the customer gave you.' },
      { choose: 'Cash', in: true, say: 'Say how it was paid.' },
      { press: 'Save payment', in: true, saved: /^POST \/payments$/, say: 'Save it. Finance checks that the money is really there.' },
    ] },
    { key: 'handover', title: 'Work is ready but not paid', steps: [
      { menu: '/jobs', say: 'Open the jobs.' },
      { open: 'Business cards', say: 'This work is ready, but the customer still owes money. Open it.' },
      { press: 'Move to {stage}', vars: { stage: 'Delivered' }, say: 'Try to hand it over.' },
      { press: 'In 3 days', in: true, say: 'It is not paid, so the sales manager decides. First say when the customer will pay.' },
      { field: 'Reason', in: true, eg: 'Old customer, pays on Friday', say: 'Write why it should go out before it is paid.' },
      { press: 'Ask the sales manager', in: true, saved: /^POST \/jobs\/\d+\/handover$/, say: 'The sales manager gets the question and you get the answer. Until then the work stays here.' },
    ] },
  ],
  abel: [START,
    { key: 'price', title: 'Set a price', steps: [
      { menu: '/opportunities', say: 'Open the opportunities.' },
      { open: 'Cards for two doctors', say: 'Sales waits for the price of this one. Open it.' },
      { field: 'Price per {unit}, before VAT (birr)', vars: { unit: 'pcs' }, eg: '9', say: 'Write the price of one piece. What the material costs is worked out beside it.' },
      { css: '.view-enter .totals-first textarea', eg: 'Do not go below 8 birr', say: 'If sales must know something, write it here. The customer does not see it.' },
      { press: 'Save the price', saved: /^POST \/opportunities\/\d+\/price$/, say: 'Save it first. Nobody is told yet.' },
      { css: '.review', say: 'Read it once more. “Change” takes you back.' },
      { press: 'Send to {names}', vars: { names: 'Meron' }, saved: /^POST \/opportunities\/\d+\/price$/, say: 'Now send it. Sales is told at once and can make the proforma.' },
    ] },
    { key: 'special', title: 'Approve a special price', steps: [
      { menu: '/proformas', say: 'Open the proformas.' },
      { open: 'Loyalty cards', say: 'Sales gave this customer a special price. It cannot go out before you agree.' },
      { press: 'Send back', look: true, say: 'If the price is not right, press this and write why.' },
      { press: 'Approve prices', saved: /^POST \/proformas\/\d+\/approve$/, say: 'This price is fine. Approve it.' },
    ] },
    { key: 'extra', title: 'Material for a reprint', steps: [
      { menu: '/jobs', say: 'Open the jobs.' },
      { open: 'Launch day banners', say: 'Something went wrong in printing and more material is needed. Open the job.' },
      { press: 'Do not approve', look: true, say: 'Read the reason first. If you do not agree, press this and say why.' },
      { press: 'Approve', saved: /^POST \/material-requests\/\d+\/decide$/, say: 'Approve it. The stock goes down by itself.' },
    ] },
    { key: 'credit', title: 'Hand over on credit', steps: [
      { menu: '/jobs', say: 'Open the jobs.' },
      { open: 'Business cards', say: 'This work is ready, but the customer still owes money. Open it.' },
      { press: 'Move to {stage}', vars: { stage: 'Delivered' }, say: 'Only you and the admin can let unpaid work go out. Press here.' },
      { press: 'In 3 days', in: true, say: 'Set the day on which the customer pays.' },
      { field: 'Reason', in: true, eg: 'Old customer, always pays', say: 'Write why you allow it.' },
      { press: 'Hand over on credit', in: true, saved: /^POST \/jobs\/\d+\/stage$/, say: 'Finance now follows up this money until it is paid.' },
    ] },
    { key: 'count', title: 'Check a stock count', steps: [
      { menu: '/counts', say: 'Open the stock counts.' },
      { open: 'SC-', say: 'The stock keeper has finished this count. Open it.' },
      { css: '.view-enter table', say: 'Only what differs matters: what the system says, what was found, and why.' },
      { press: 'Count again', look: true, say: 'If a number looks wrong, let it be counted again.' },
      { press: 'Accept and correct the stock', saved: /^POST \/counts\/\d+\/decide$/, say: 'If you agree, accept it. Only then does the stock change.' },
    ] },
  ],
  dawit: [START,
    { key: 'design', title: 'Finish a design', steps: [
      { menu: '/jobs', say: 'Open the jobs.' },
      { open: 'Holiday menu', say: 'This design is yours. Open the job.' },
      { panel: 'Work to do', optional: true, say: 'Here you see what the customer ordered.' },
      { press: 'Design finished', say: 'Press this when your design is finished.' },
      { choose: 'A link, such as Google Drive', in: true, say: 'You can add the file itself or a link. For practice, choose the link.' },
      { field: 'Design link', in: true, eg: 'https://drive.google.com/practice', say: 'Paste the link of the design.' },
      { field: 'Note', in: true, eg: 'Two options, check the phone number', say: 'Tell sales what the customer should look at.' },
      { press: 'Design finished', in: true, saved: /^POST \/jobs\/\d+\/stage$/, say: 'Sales is told and shows it to the customer.' },
    ] },
    { key: 'ask', title: 'Ask a colleague', steps: [
      { menu: '/jobs', say: 'Open the jobs.' },
      { open: 'Window stickers', say: 'Something is not clear in this job. Open it.' },
      { css: '.view-enter textarea', eg: 'Which blue does the customer want?', say: 'Write your question here.' },
      { press: 'Save', saved: /^PUT \/comments\/draft$/, say: 'Save it first. Nobody is told yet.' },
      { css: '.note-to button', click: true, say: 'Now choose who gets it. Press a name.' },
      { css: '.note-review .button.primary', click: true, saved: /^POST \/comments$/, say: 'Send it. The answer comes to your notifications.' },
    ] },
  ],
  yared: [START,
    { key: 'material', title: 'Write down the material you used', steps: [
      { menu: '/jobs', say: 'Open the jobs.' },
      { open: 'Launch day banners', say: 'You are printing this one. Open it.' },
      { press: 'Use material', say: 'Press here each time you take material for this job.' },
      { choose: 'Used on a job', in: true, say: 'Say whether it was used or wasted.' },
      { field: 'Material', in: true, pick: true, eg: 'flex', say: 'Type a part of the name, then press the material in the list.' },
      { field: 'Quantity', in: true, eg: '3', say: 'Write how much you took.' },
      { field: 'What it was for', in: true, optional: true, eg: 'Two banners', say: 'Write what it was for.' },
      { press: 'Save', in: true, saved: /^POST \/materials\/\d+\/use$/, say: 'Save it. The stock goes down, and the cost of the job is right.' },
    ] },
    { key: 'reprint', title: 'Something went wrong', steps: [
      { menu: '/jobs', say: 'Open the jobs.' },
      { open: 'Graduation certificates', say: 'Imagine that some of these came out badly. Open the job.' },
      { press: 'Reprint or extra', say: 'Press here when you need more material than planned.' },
      { choose: 'Reprint after a mistake', in: true, say: 'Say that it must be printed again.' },
      { field: 'Material', in: true, pick: true, eg: 'Art card 300', say: 'Type a part of the name, then press the material in the list.' },
      { field: 'Quantity', in: true, eg: '5', say: 'Write how much you need.' },
      { field: 'What happened', in: true, eg: 'The paper was wet', say: 'Write honestly what happened.' },
      { press: 'Ask for approval', in: true, saved: /^POST \/jobs\/\d+\/extra$/, say: 'The sales manager answers. You get a message.' },
    ] },
    { key: 'ready', title: 'The work is ready', steps: [
      { menu: '/jobs', say: 'Open the jobs.' },
      { open: 'Graduation certificates', say: 'Imagine that this work is cut and packed. Open it.' },
      { press: 'Move to {stage}', vars: { stage: 'Ready' }, saved: /^POST \/jobs\/\d+\/stage$/, say: 'Press this when it can be taken. Sales is told and calls the customer.' },
    ] },
  ],
  bekele: [START,
    { key: 'receive', title: 'Goods arrive', steps: [
      { menu: '/purchases', say: 'Open the purchases.' },
      { open: 'Art card 300 g', say: 'The rest of this order has come. Open it.' },
      { press: 'Receive goods', say: 'Press here when the goods are in front of you.' },
      { css: '.receive', in: true, say: 'Count each one. If less has come, write what really came.' },
      { field: 'Supplier invoice number', in: true, optional: true, eg: 'PRACTICE-1', say: 'Copy the number from the paper that came with it.' },
      { press: 'Add to stock', in: true, saved: /^POST \/purchases\/\d+\/receive$/, say: 'The stock goes up, and finance sees that the goods are here.' },
    ] },
    { key: 'give', title: 'Give out material', steps: [
      { menu: '/stock', say: 'Open the stock.' },
      { css: '.view-enter .search input', eg: '80', say: 'Type the weight of the paper, or a part of its name.' },
      { open: 'Offset paper 80 g, A4', say: 'Somebody asks you for this paper. Open it.' },
      { press: 'Use', say: 'Press here each time something leaves the stock.' },
      { field: 'Quantity', in: true, eg: '2', say: 'Write how much you gave.' },
      { field: 'What it was for', in: true, optional: true, eg: 'Office printer', say: 'Write who took it and what for.' },
      { press: 'Save', in: true, saved: /^POST \/materials\/\d+\/use$/, say: 'Save it at once, not in the evening. Then the numbers stay right.' },
    ] },
    { key: 'count', title: 'Count the stock', steps: [
      { menu: '/counts', say: 'Open the stock counts.' },
      { press: 'Start a count', say: 'Press here to start.' },
      { field: 'What to count', in: true, pick: true, eg: 'Blanks & gifts', say: 'For practice, count only one group. Press here and choose it.' },
      { press: 'Start', in: true, saved: /^POST \/counts$/, say: 'Start the count.' },
      { field: 'Good', eg: '45', say: 'Go to the shelf, count, and write what you can still use. The system does not show you its own number.' },
      { field: 'Damaged', eg: '0', say: 'Write how many are broken or wet. Write 0 when there are none.' },
      { press: 'Finish the count', saved: /^PUT \/counts\/\d+$/, say: 'Send it. The sales manager checks the differences.' },
    ] },
  ],
  selam: [START,
    { key: 'confirm', title: 'Check that money arrived', steps: [
      { menu: '/money/received', say: 'Open the payments that were received.' },
      { open: 'RC-', say: 'Sales wrote down this payment. Open it.' },
      { press: 'Void', look: true, say: 'If the money is not there, press this and write why.' },
      { press: 'It arrived', saved: /^POST \/payments\/\d+\/confirm$/, say: 'Look in the bank, in Telebirr or in the drawer. If the money is there, press this.' },
    ] },
    { key: 'expense', title: 'Write down an expense', steps: [
      { menu: '/money/expenses', say: 'Open the expenses.' },
      { press: 'Record expense', say: 'Press here each time money goes out.' },
      { field: 'Description', in: true, eg: 'Taxi for a delivery', say: 'Write what it was for.' },
      { field: 'Amount (birr)', in: true, eg: '350', say: 'Write how much was paid.' },
      { choose: 'Without VAT', in: true, say: 'Say whether there is a VAT receipt. A taxi has none.' },
      { press: 'Save expense', in: true, saved: /^POST \/expenses$/, say: 'Save it.' },
    ] },
    { key: 'follow', title: 'Follow up a credit', steps: [
      { menu: '/money/unpaid', say: 'Open the jobs that are not paid.' },
      { press: 'Follow up', say: 'This customer should have paid by now. Call, then press here.' },
      { field: 'What the customer said', in: true, eg: 'Pays on Monday by Telebirr', say: 'Write what the customer told you.' },
      { press: 'In 3 days', in: true, say: 'Choose when you will ask again. The system reminds you on that day.' },
      { press: 'Save', in: true, saved: /^POST \/jobs\/\d+\/credit$/, say: 'Save it. It comes back until the money is there.' },
    ] },
    { key: 'supplier', title: 'Pay a supplier', steps: [
      { menu: '/purchases', say: 'Open the purchases.' },
      { open: 'Banner flex 440 g', say: 'A part of this one is still to be paid. Open it.' },
      { press: 'Pay the supplier', say: 'Press here when you pay.' },
      { field: 'Amount (birr)', in: true, say: 'The rest is filled in already. Change it if you pay less.' },
      { press: 'Save payment', in: true, saved: /^POST \/purchases\/\d+\/pay$/, say: 'Save it. It is written into the expenses by itself.' },
    ] },
    { key: 'closing', title: 'Close the day', steps: [
      { menu: '/closing', say: 'Open the day closing. Do this every evening.' },
      { press: 'It arrived', optional: true, saved: /^POST \/payments\/\d+\/confirm$/, say: 'Every payment must be checked first. Press this when the money is there.' },
      { field: 'Cash counted in the drawer (birr)', eg: '6000', say: 'Count the money in the drawer and write it here.' },
      { field: 'Taken to the bank after counting (birr)', eg: '0', say: 'Write what you take to the bank. The rest is the start of tomorrow.' },
      { field: 'Came in on the statement (birr)', optional: true, eg: '2000', say: 'Look at the statement and write what came in.' },
      { field: 'Went out on the statement (birr)', optional: true, eg: '0', say: 'Write what went out.' },
      { field: 'Reason for the difference', optional: true, eg: 'Taxi without a receipt', say: 'The numbers do not match. Write why.' },
      { press: 'Close the day', saved: /^POST \/closings$/, say: 'Close it. After this the day cannot be changed.' },
    ] },
  ],
  hana: [START,
    { key: 'purchase', title: 'Approve a purchase', steps: [
      { menu: '/purchases', say: 'Open the purchases.' },
      { open: 'Offset paper 80 g, A4, Glossy', say: 'Finance wants to buy this. Open it.' },
      { press: 'Do not approve', look: true, say: 'If you do not agree, press this and write why.' },
      { press: 'Approve purchase', saved: /^POST \/purchases\/\d+\/approve$/, say: 'Approve it. Now it can be received and paid.' },
    ] },
    { key: 'resources', title: 'A material has a new price', steps: [
      { menu: '/resources', say: 'Open the resource prices.' },
      { press: 'Update prices', say: 'Press here when a supplier changes the prices.' },
      { css: '.view-enter .page input[aria-label]', eg: '160', say: 'Write the new price of this material.' },
      { css: '.view-enter .page-head .button.primary', saved: /^POST \/materials\/prices$/, say: 'Save it. New prices for customers are worked out from this.' },
    ] },
    { key: 'pricelist', title: 'The price list', steps: [
      { menu: '/settings/prices', say: 'Open the price list.' },
      { press: 'Edit', say: 'Every product has its own price. Open the first one.' },
      { field: 'Price before VAT (birr)', in: true, eg: '700', say: 'Write what the customer pays for one.' },
      { press: 'Save', in: true, saved: /^PUT \/services\/\d+$/, say: 'Save it. Sales can use this price without asking.' },
    ] },
    { key: 'staff', title: 'Add a staff member', steps: [
      { menu: '/settings/staff', say: 'Open the staff.' },
      { press: 'New staff member', say: 'Press here when somebody new starts.' },
      { field: 'Name', in: true, eg: 'Kidus', say: 'Write the name.' },
      { field: 'Username', in: true, eg: 'kidus', say: 'This is what the person types to sign in.' },
      { field: 'Password', in: true, eg: 'practice-123', say: 'Give a first password. The person can change it later.' },
      { field: 'Team', in: true, pick: true, eg: 'Sales', say: 'Choose the team. It decides which messages the person gets.' },
      { choose: 'Sales & front desk', in: true, say: 'Choose what the person may do. Each one sees only what the work needs.' },
      { press: 'Save', in: true, saved: /^POST \/staff$/, say: 'Save it. The person can sign in now.' },
    ] },
    { key: 'reports', title: 'See how the business is doing', steps: [
      { menu: '/day', say: 'Open the report of one day.' },
      { css: '.view-enter .page', say: 'Everything of the day is on one page: money, jobs and stock.' },
      { menu: '/reports', say: 'Open the reports for a longer time.' },
      { press: 'Last month', say: 'Choose the time you want to see.' },
      { css: '.view-enter .page', say: 'What came in, what went out, and who the best customers are.' },
    ] },
  ],
};
