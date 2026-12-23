// What sales ask about each product of the catalog, in the order they ask it. The 14 products priced from the list have their own choices in catalog.json.
import type { SpecGroup } from '../shared/domain.ts';

const one = (name: string, ...choices: string[]): SpecGroup => ({ name, choices });
const many = (name: string, ...choices: string[]): SpecGroup => ({ name, choices, kind: 'many' });
const number = (name: string): SpecGroup => ({ name, choices: [], kind: 'number' });
const words = (name: string): SpecGroup => ({ name, choices: [], kind: 'text' });

const OTHER = 'Other size';
const A = { A6: 'A6 (105 × 148 mm)', A5: 'A5 (148 × 210 mm)', A4: 'A4 (210 × 297 mm)', A3: 'A3 (297 × 420 mm)', A2: 'A2 (420 × 594 mm)', A1: 'A1 (594 × 841 mm)', A0: 'A0 (841 × 1189 mm)' };
const size = (...choices: string[]) => one('Size', ...choices, OTHER);
const card = (...gsm: number[]) => gsm.map((n) => `Thick card (art card), ${n} gsm`);
const thin = (...gsm: number[]) => gsm.map((n) => `Thin paper (art paper), ${n} gsm`);
const office = (...gsm: number[]) => gsm.map((n) => `Office paper (bond), ${n} gsm`);
const pages = number('Pages');
const sides = one('Sides', 'One side', 'Two sides');
const colour = (name = 'Print colour') => one(name, 'Full colour', 'Black and white');
const LAMINATION = ['No lamination', 'Matt lamination', 'Gloss lamination'];
const SOFT = 'Soft-touch (velvet) lamination';
const lamination = one('Lamination', ...LAMINATION);
const softLamination = one('Lamination', ...LAMINATION, SOFT);
const coverLamination = one('Cover lamination', ...LAMINATION, SOFT);
const cover = (...gsm: number[]) => one('Cover paper', ...card(...gsm));
const inside = (...papers: string[]) => one('Inside paper', ...papers);
const extras = (...choices: string[]) => many('Extras', ...choices);
const install = one('Installation', 'We install it', 'The customer installs it');
const measured = words('Length × width × height');
const logo = (...choices: string[]) => one('Logo method', ...choices);
const place = many('Print place', 'Front', 'Back', 'Chest', 'Sleeve');
const garment = (method: SpecGroup) => [words('Colour'), words('Sizes and how many of each'), place, method];
const film = [install];
const numbered = [number('Start number')];
const ncr = one('Copies in each set', '2 copies', '3 copies', '4 copies');

export const QUESTIONS: Record<string, SpecGroup[]> = {
  // Business stationery
  'folded-business-card': [one('Fold side', 'Long side', 'Short side'), one('Paper', ...card(300)), lamination, extras('Spot UV', 'Foil', 'Rounded corners')],
  'plastic-pvc-card': [one('Plastic', 'Clear', 'White', 'Frosted'), sides],
  'dl-envelope': [one('Window', 'With window', 'No window'), one('Paper', ...office(80, 100, 120)), colour()],
  'c5-envelope-fits-a5': [one('Envelope colour', 'White', 'Brown'), colour()],
  'c4-envelope-fits-a4': [one('Envelope colour', 'White', 'Brown'), colour()],
  'presentation-folder': [one('Paper', ...card(300, 350)), softLamination, one('Pockets', 'One pocket', 'Two pockets'), extras('Card slot', 'Spot UV', 'Foil')],
  'compliment-slip': [one('Paper', ...office(100, 120)), sides],
  notepad: [size(A.A6, A.A5, A.A4), one('Paper', ...office(70, 80)), one('Sheets in each pad', '25', '50', '100'), one('Binding', 'Glued at the top', 'Spiral')],
  // Marketing prints
  'a2-a1-and-a0-poster': [size(A.A2, A.A1, A.A0), one('Paper', 'Photo paper', 'Art paper roll'), lamination, one('Mounting', 'No mounting', 'On foam board')],
  bookmark: [one('Paper', ...card(300, 350)), sides, lamination, extras('Hole', 'Ribbon')],
  'voucher-or-gift-card': [one('Paper', ...thin(170, 200), ...card(300)), sides, extras('Numbering', 'Perforation', 'Foil')],
  'table-tent': [size(A.A6, A.A5), one('Paper', ...card(300, 350)), lamination],
  menu: [size(A.A5, A.A4, A.A3), pages, one('Paper', ...card(300, 350), 'Synthetic paper (waterproof)'), one('Lamination', 'Matt lamination', 'Gloss lamination', 'Sealed in plastic (waterproof)', 'No lamination')],
  // Books and publications
  'company-profile': [size(A.A5, A.A4), pages, cover(250, 300), coverLamination, inside(...thin(130, 150, 170)), one('Binding', 'Stapled', 'Glued (perfect binding)'), extras('Spot UV', 'Foil', 'Embossing')],
  'annual-report': [size(A.A5, A.A4), pages, cover(300), coverLamination, inside(...thin(115, 130, 150)), one('Binding', 'Glued (perfect binding)', 'Stapled')],
  catalogue: [size(A.A5, A.A4), pages, cover(250, 300), coverLamination, inside(...thin(115, 130, 150)), one('Binding', 'Stapled', 'Glued (perfect binding)')],
  'stapled-booklet': [size(A.A5, A.A4), pages, cover(200, 250), coverLamination, inside(...office(80, 100), ...thin(115, 130, 150)), colour('Inside colour')],
  'paperback-book': [size(A.A6, A.A5, A.A4), pages, cover(250, 300), coverLamination, inside(...office(70, 80), 'Cream paper, 80 gsm', ...thin(115)), colour('Inside colour'), one('Binding', 'Glued (perfect binding)', 'Glued and sewn'), extras('Spot UV', 'Foil', 'Embossing', 'Folded cover flaps')],
  'hardcover-book': [size(A.A5, A.A4), pages, one('Cover', 'Printed paper on board', 'Cloth', 'PU leather'), coverLamination, inside(...office(80, 100), 'Cream paper, 80 gsm', ...thin(115, 130, 150)), colour('Inside colour'), extras('Foil title', 'Ribbon', 'Dust jacket')],
  magazine: [size(A.A5, A.A4), pages, cover(200, 250), one('Cover finish', 'Gloss lamination', 'Matt lamination', 'Varnish', 'No finish'), inside(...thin(90, 115, 130)), one('Binding', 'Stapled', 'Glued (perfect binding)')],
  'thesis-or-research-paper': [size(A.A4), pages, one('Binding', 'Hard cover with foil title', 'Spiral', 'Thermal'), words('Cover colour'), colour('Inside colour'), sides],
  'branded-notebook-or-diary': [size(A.A6, A.A5, A.A4), pages, one('Cover', 'Printed card', 'Hard board', 'PU leather'), one('Binding', 'Spiral', 'Hard binding'), inside(...office(70, 80, 100)), one('Inside pages', 'Lined', 'Plain', 'Dated'), logo('Print', 'Foil', 'Pressed in (deboss)')],
  // Forms and receipts
  'invoice-or-receipt-book': [size(A.A6, A.A5, A.A4), ncr, one('Sets in each book', '25', '50', '100'), ...numbered, colour(), extras('Perforation', 'Board cover')],
  'delivery-note-or-order-book': [size(A.A5, A.A4), ncr, one('Sets in each book', '25', '50', '100'), ...numbered, colour()],
  'payment-voucher-book': [size(A.A5, A.A4), one('Copies in each set', '1 copy', '2 copies', '3 copies'), one('Sets in each book', '25', '50', '100'), ...numbered],
  'office-form': [size(A.A5, A.A4), one('Paper', ...office(70, 80)), sides, colour(), extras('Hole punch')],
  'queue-or-parking-ticket': [size('70 × 100 mm'), one('Paper', ...office(80, 100), ...card(200)), ...numbered, extras('Perforation')],
  // Stickers and labels
  'waterproof-vinyl-sticker': [words('Size and shape'), one('Vinyl', 'White', 'Clear'), one('Lamination', 'Gloss lamination', 'Matt lamination', 'No lamination'), one('Supplied', 'On sheets', 'Cut one by one')],
  'bottle-or-jar-label': [words('Label size'), one('Material', 'Paper', 'Plastic film (waterproof)'), lamination, extras('Foil')],
  'roll-labels': [words('Label size'), one('Material', 'Paper', 'Plastic film (waterproof)'), one('Finish', 'Varnish', 'Gloss lamination', 'Matt lamination', 'No finish'), one('Roll core', '25 mm', '40 mm', '76 mm')],
  'warranty-or-tamper-sticker': [words('Label size'), one('Material', 'Breaks when removed', 'Hologram'), extras('Numbering', 'QR code')],
  // Packaging
  'product-box': [measured, one('Board', ...card(300, 350, 400), 'Boxboard, 350 gsm'), softLamination, extras('Spot UV', 'Foil', 'Embossing', 'Window')],
  'cake-or-food-box': [measured, one('Board', 'Food-safe board, 300 gsm', 'Food-safe board, 350 gsm'), one('Window', 'With window', 'No window')],
  'corrugated-carton': [measured, one('Board', '3 ply', '5 ply'), one('Print colour', 'No print', 'One colour', 'Full colour')],
  'rigid-gift-box': [measured, one('Lid', 'Lift-off lid', 'Magnet lid', 'Drawer'), softLamination, extras('Foil', 'Insert', 'Ribbon')],
  'paper-shopping-bag': [measured, one('Paper', 'Brown kraft', 'White kraft', ...thin(170, 200)), lamination, one('Handle', 'Rope', 'Twisted paper', 'Ribbon')],
  'hang-tag': [size('50 × 90 mm'), one('Paper', ...card(300, 350), 'Brown kraft'), lamination, sides, extras('Hole', 'String')],
  'paper-cup-or-sleeve': [one('Cup size', '4 oz', '8 oz', '12 oz', 'Sleeve only'), one('Print colour', 'One colour', 'Full colour')],
  // Banners and signs
  'flex-banner': [one('Material', 'Banner flex, 440 gsm', 'Banner flex, 510 gsm'), many('Finishing', 'Hem', 'Eyelets', 'Wooden frame'), install],
  'mesh-banner': [many('Finishing', 'Hem', 'Eyelets'), install],
  'roll-up-banner': [one('Width', '800 mm', '850 mm', '1000 mm'), one('Stand', 'Standard', 'Heavy', 'Print only, no stand')],
  'x-banner': [size('600 × 1600 mm', '800 × 1800 mm'), one('Stand', 'With stand', 'Print only, no stand')],
  'pop-up-backdrop': [one('Width', '2300 mm', '3000 mm', '4000 mm'), one('Shape', 'Straight', 'Curved'), one('Material', 'Fabric', 'PVC panels'), extras('Lights', 'Carry case')],
  'wall-or-shop-vinyl': [lamination, ...film],
  'frosted-glass-film': [one('Made by', 'Cut letters and shapes', 'Printed'), ...film],
  'one-way-vision-film': film,
  'vehicle-branding': [words('Vehicle model'), one('Coverage', 'Whole vehicle', 'Part of the vehicle', 'Logo and letters only'), one('Lamination', 'Gloss lamination', 'Matt lamination')],
  'foam-board-sign': [size(A.A3, A.A2, A.A1, A.A0), one('Thickness', '3 mm', '5 mm', '10 mm'), one('Stand', 'With stand', 'No stand')],
  'acrylic-or-metal-office-sign': [size(A.A4, A.A3), one('Material', 'Acrylic', 'Aluminium', 'Brass'), one('Fixing', 'Wall spacers', 'Glue or tape', 'Table stand'), install],
  'lightbox-or-3d-letters': [words('Size and shape'), one('Material', 'Acrylic', 'Flex face', 'Aluminium'), one('Light', 'With light', 'No light'), install],
  'feather-or-table-flag': [one('Flag', 'Table flag', 'Feather, 2 m', 'Feather, 3 m', 'Feather, 4 m'), one('Base', 'Ground spike', 'Cross base', 'Table base', 'No base'), sides],
  // Events and weddings
  'wedding-invitation': [one('Paper', 'Pearl card', 'Textured card', ...card(300)), one('Foil colour', 'No foil', 'Gold', 'Silver', 'Rose gold'), one('Envelope', 'With envelope', 'No envelope'), extras('Embossing', 'Laser cut', 'Ribbon')],
  'event-invitation': [size(A.A6, A.A5), sides, one('Paper', ...card(300)), lamination, extras('Spot UV', 'Foil', 'Envelopes')],
  'greeting-or-thank-you-card': [one('Fold', 'Folded', 'Flat'), one('Paper', ...card(250, 300)), one('Envelope', 'With envelope', 'No envelope'), extras('Foil')],
  'event-ticket': [one('Paper', ...thin(170, 200), ...card(250)), sides, extras('Numbering', 'Perforation', 'QR code')],
  wristband: [one('Material', 'Tyvek (paper feel)', 'Vinyl', 'Fabric'), words('Colour'), extras('Numbering')],
  'program-booklet': [size(A.A5, A.A4), pages, one('Paper', ...thin(130, 150, 170)), one('Binding', 'Folded only', 'Stapled')],
  'trophy-medal-or-plaque': [one('Material', 'Acrylic', 'Crystal', 'Wood', 'Metal'), words('Size and shape'), words('Text to write'), one('Made by', 'Engraving', 'Colour print')],
  // Cards and badges
  'staff-or-student-id': [sides, one('Photos and names', 'The customer sends a list', 'We take the photos'), extras('Hole', 'Chip', 'Barcode', 'Hologram', 'Lanyard')],
  lanyard: [one('Width', '15 mm', '20 mm', '25 mm'), sides, one('Hook', 'Metal hook', 'Plastic clip'), extras('Safety clip')],
  'event-badge': [one('Material', 'Card in a plastic pouch', 'PVC card'), sides, one('Names', 'Names printed on each', 'Blank'), extras('Lanyard')],
  'nfc-or-rfid-card': [words('Link or data on the chip'), one('Surface', 'Gloss', 'Matt'), sides],
  'membership-or-loyalty-card': [one('Material', 'PVC card', 'Thick card (art card), 350 gsm'), sides, extras('Numbering', 'Scratch panel', 'Barcode')],
  // Promotional items
  'ceramic-mug': [one('Mug', 'White', 'Coloured inside', 'Magic (changes with heat)'), one('Print place', 'One side', 'Both sides', 'All around'), extras('Gift box')],
  'bottle-or-thermos': [one('Size', '500 ml', '750 ml'), words('Colour'), logo('Engraving', 'Colour print')],
  'branded-pen': [one('Pen', 'Plastic', 'Metal'), one('Ink colour', 'Blue', 'Black'), logo('One-colour print', 'Colour print', 'Engraving')],
  'key-holder': [one('Material', 'Acrylic', 'Metal', 'Wood', 'PVC'), words('Size and shape'), sides],
  'button-badge': [one('Diameter', '25 mm', '44 mm', '58 mm', '75 mm'), one('Back', 'Pin', 'Magnet', 'Mirror')],
  'usb-flash-drive': [one('Capacity', '8 GB', '16 GB', '32 GB', '64 GB'), one('Material', 'Plastic', 'Metal', 'Wood'), extras('Gift box')],
  umbrella: [one('Umbrella', 'Folding', 'Long', 'Large (golf)'), words('Colour'), one('Printed panels', '1', '2', '4', '8')],
  'mouse-pad': [size('220 × 180 mm'), one('Thickness', '2 mm', '3 mm', '4 mm')],
  'wall-clock': [one('Diameter', '250 mm', '300 mm'), words('Frame colour')],
  'corporate-gift-set': [many('Items in the box', 'Notebook', 'Pen', 'Bottle', 'Mug', 'Card holder', 'USB flash drive'), one('Box', 'Printed box', 'Plain box', 'No box'), logo('Engraving', 'Colour print')],
  // Clothing
  'round-neck-t-shirt': [one('Fabric', 'Cotton', 'Polyester'), ...garment(logo('Heat press', 'Screen print'))],
  'polo-shirt': garment(logo('Embroidery', 'Print')),
  cap: [words('Colour'), logo('Embroidery', 'Patch', 'Heat press')],
  'safety-vest-or-uniform': [one('Type', 'Vest', 'Overall', 'Shirt and trousers'), ...garment(logo('Heat press', 'Embroidery'))],
  'tote-bag': [one('Fabric', 'Cotton canvas', 'Non-woven'), sides, one('Print colour', 'One colour', 'Full colour')],
  'team-jersey': [words('Colour'), words('Sizes and how many of each'), many('On each shirt', 'Player name', 'Number', 'Sponsor logo')],
  // Calendars, photo and decor
  'wall-calendar': [size(A.A3, A.A2), one('Sheets', '1 sheet', '6 sheets', '12 sheets'), one('Dates', 'Ethiopian', 'Gregorian', 'Both calendars'), one('Paper', ...thin(150, 170, 200)), lamination],
  'desk-calendar': [size(A.A5), one('Sheets', '6 sheets', '12 sheets'), one('Dates', 'Ethiopian', 'Gregorian', 'Both calendars'), one('Paper', ...card(200, 250))],
  'pocket-calendar': [one('Dates', 'Ethiopian', 'Gregorian', 'Both calendars'), one('Paper', ...card(300, 350)), lamination, extras('Rounded corners')],
  'photo-print': [size('100 × 150 mm', '130 × 180 mm', A.A4), one('Surface', 'Gloss', 'Matt')],
  'photo-book': [size('200 × 200 mm', A.A4), pages, coverLamination],
  'canvas-print': [size('400 × 600 mm', '600 × 900 mm'), one('Frame', 'With wooden frame', 'No frame')],
  wallpaper: [one('Surface', 'Smooth', 'Textured'), install],
  // Digital and quick services
  'black-and-white-print-or-copy': [size(A.A4, A.A3), sides, extras('Staple', 'Hole punch', 'Spiral')],
  'colour-print-or-copy': [size(A.A4, A.A3, 'SRA3 (320 × 450 mm)'), one('Paper', ...office(80), ...thin(130, 150, 200), ...card(300)), sides, lamination],
  'plan-or-drawing-print': [size(A.A2, A.A1, A.A0), colour(), extras('Folded to A4')],
  'document-or-photo-scan': [pages, one('File type', 'PDF', 'JPG', 'TIFF'), one('Quality', 'Normal (300 dpi)', 'High (600 dpi)')],
  'pouch-lamination': [size('ID card', A.A5, A.A4, A.A3), one('Surface', 'Gloss', 'Matt')],
  'binding-service': [size(A.A5, A.A4, A.A3), one('Binding', 'Plastic comb', 'Metal wire', 'Thermal', 'Hard cover'), pages, words('Cover colour')],
  'logo-and-brand-design': [many('Files the customer needs', 'Logo', 'Business card', 'Letterhead', 'Brand guide', 'Social media')],
  'print-artwork-design': [words('Product to design'), pages],
  'digital-business-card-or-qr-menu': [one('Page', 'Business card', 'Menu'), one('Language', 'Amharic', 'English', 'Amharic and English'), extras('QR print', 'NFC card')],
  'social-media-design': [number('Posts'), many('Post sizes', 'Square (1080 × 1080)', 'Portrait (1080 × 1350)', 'Story (1080 × 1920)'), one('Post type', 'Picture', 'Video')],
};
