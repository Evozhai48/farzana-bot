// ============================================================
//  BotRental MY — Multi-Tenant WhatsApp Chatbot
//  Meta WhatsApp Cloud API  →  Claude API  →  Auto-reply
//
//  TRUE MULTI-TENANCY: one deployment can now serve many paying
//  clients at once. Each incoming message tells us which Meta
//  phone_number_id it arrived on; we look that ID up in RESTAURANTS
//  and reply as that specific client. Add a `phoneNumberId` (and
//  optionally `ownerWhatsapp`) to a restaurant's config once their
//  own WhatsApp number is registered in Meta Business Manager —
//  no other code changes or redeploys needed to onboard them.
//
//  BRING-YOUR-OWN META ACCOUNT: a client can also register their
//  number under their OWN Meta Business Manager/WABA (their own
//  card on file, their own messaging costs) instead of yours. In
//  that case also set `accessToken` on their config to the token
//  they generated (or granted via partner access) for their WABA —
//  otherwise the shared META_ACCESS_TOKEN is used, which only
//  works for numbers living inside YOUR Business Manager.
//
//  DEMO_RESTAURANT_ID is kept as a fallback: if an incoming
//  phone_number_id doesn't match any configured client (e.g. the
//  shared demo number, or a client not yet given their own number),
//  the bot falls back to whichever restaurant DEMO_RESTAURANT_ID
//  points to. This preserves the old single-tenant demo behavior.
// ============================================================

import express from "express";
import twilio from "twilio";
import Anthropic from "@anthropic-ai/sdk";
import { buildClinicConfig } from "./clinic_bot_template.js";
import dotenv from "dotenv";

dotenv.config();

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

// ── Clients ────────────────────────────────────────────────
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
let twilioClient = null;
try {
  twilioClient = twilio(
    process.env.TWILIO_ACCOUNT_SID,
    process.env.TWILIO_AUTH_TOKEN
  );
} catch (err) {
  console.warn("⚠️ Twilio client not initialized (invalid/missing credentials) — skipping. This is expected if you've moved to Meta Cloud API.");
}

// — Meta WhatsApp Cloud API webhook ————————————————————
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN;

app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("Webhook verified ✅");
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

// — Send a WhatsApp message via Meta Cloud API ————————————————————
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const META_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN;

async function sendWhatsAppMeta(to, text, phoneNumberId = PHONE_NUMBER_ID, accessToken = META_ACCESS_TOKEN) {
  try {
    const res = await fetch(
      `https://graph.facebook.com/v25.0/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "text",
          text: { body: text },
        }),
      }
    );
    const data = await res.json();
    if (!res.ok) {
      console.error("❌ Meta send error:", JSON.stringify(data));
    } else {
      console.log(`✅ Sent to ${to}: ${text}`);
    }
    return data;
  } catch (err) {
    console.error("❌ Failed to send via Meta:", err.message);
  }
}

// ── In-memory stores ───────────────────────────────────────
// Conversation history per customer (resets after 2 hrs idle)
const conversations = {};
// Orders pending follow-up { customerNumber: { orderedAt, items } }
const pendingFollowUps = {};

// ============================================================
//  RESTAURANT CONFIGS — multi-tenant demo data
//
//  Add a new entry here for each prospect before a live demo.
//
//  DEMO / TRIAL clients (no dedicated WhatsApp number yet):
//  leave `phoneNumberId` unset. Set DEMO_RESTAURANT_ID=<key>
//  (DigitalOcean env var) to make them the fallback restaurant.
//
//  LIVE PAYING clients (own number registered in Meta Business
//  Manager): add `phoneNumberId: "<their Meta phone_number_id>"`
//  and, optionally, `ownerWhatsapp: "<owner's WhatsApp number>"`.
//  The bot will then route their customers' messages to this
//  config automatically — no env var change, no redeploy, no new
//  $5/month server. Just add the entry and it's live.
//
//  TIER + ALERT RECIPIENTS:
//  Add `tier: "Starter" | "Growth" | "Pro"`. It now controls features:
//    - Starter: alerts go to the owner only (even if alertNumbers is set);
//               no table reservations (the bot politely declines them)
//    - Growth:  alerts go to everyone in alertNumbers (owner + staff)
//    - Pro:     same as Growth, PLUS `customTone: "<how the bot should sound>"`
//               is applied to the bot's replies (ignored on other tiers)
//  No tier set = old behavior (used by demo configs).
//  For Starter (order/complaint alert to owner only), set `ownerWhatsapp`
//  as above. For Growth ("owner + staff group" as pitched), set
//  `alertNumbers: ["<owner number>", "<staff number 1>", ...]` instead —
//  each person gets their own individual WhatsApp message, since the
//  Meta Cloud API cannot post into an actual WhatsApp group chat. If
//  `alertNumbers` is set it takes priority over `ownerWhatsapp`.
//
//  If the client registered their number under THEIR OWN Meta
//  Business Manager (their own card on file) instead of yours,
//  also add `accessToken: "<their WABA access token>"` — either a
//  System User token they generated themselves, or the token you
//  get once they've added you as a partner on their account. Leave
//  it unset for clients living inside your own Business Manager.
//
//  Default fallback is "generic" (blank template) instead of
//  "farzana" — fill in the bracketed fields live during a call,
//  or add a new named key per prospect. "farzana" is kept below
//  as a saved reference config, not the active default.
// ============================================================
const RESTAURANTS = {
  farzana: {
    name: "Farzana Corner",
    assistantName: "Hana",
    // phoneNumberId: "<Meta phone_number_id once they go live>",
    // ownerWhatsapp: "<owner's WhatsApp number for order/complaint alerts>",
    // accessToken: "<only if this client uses their OWN Meta Business Manager>",
    address: "927, Jalan Mawar, Kampung Sungai Kayu Ara, 47400 Petaling Jaya, Selangor",
    phone: "017-316 2057",
    hours: "Open 24 hours, 7 days a week",
    priceRange: "RM 1 – RM 20 per person",
    services: "Dine-in, Takeaway, Delivery (Grab & Foodpanda)",
    menu: `
Roti & Breakfast:
- Roti Canai – RM 1.50
- Roti Telur – RM 2.50
- Roti Bawang – RM 2.00
- Roti Pisang – RM 2.50
- Roti Sardin – RM 3.00
- Roti Tissue – RM 4.50
- Roti John – RM 6.00
- Murtabak Daging – RM 7.00
- Murtabak Ayam – RM 6.50
- Nasi Lemak (Basic) – RM 3.00
- Nasi Lemak Special (with fried chicken) – RM 7.00
- Mihun Sup – RM 5.00

Nasi:
- Nasi Kandar Ayam – RM 8.00
- Nasi Kandar Daging – RM 9.50
- Nasi Kandar Campur (2 lauk) – RM 9.00
- Nasi Goreng Ayam – RM 7.00
- Nasi Goreng Kampung – RM 8.00
- Nasi Goreng Seafood – RM 9.50
- Nasi Briyani Ayam – RM 9.00
- Nasi Briyani Daging – RM 10.00
- Nasi Putih + Lauk (pilih 2) – RM 7.50

Mee & Mihun:
- Mee Goreng – RM 7.00
- Mihun Goreng – RM 7.00
- Maggi Goreng – RM 7.50
- Mee Rebus – RM 6.50
- Mee Bandung – RM 7.00
- Kuey Teow Goreng – RM 7.50

Sup & Side Dishes:
- Sup Ekor – RM 12.00
- Sup Tulang – RM 10.00
- Sup Kambing – RM 13.00
- Ayam Goreng (1 piece) – RM 4.00
- Telur Mata – RM 1.50
- Sayur Campur – RM 3.00
- Ikan Goreng – RM 5.00

Satay (min 10 sticks):
- Sate Ayam – RM 0.80/stick
- Sate Daging – RM 1.00/stick

Western (Light):
- Chicken Chop – RM 12.00
- Fish & Chips – RM 13.00

Minuman:
- Teh Tarik – RM 2.00
- Teh O – RM 1.50
- Teh C – RM 2.20
- Teh C Peng – RM 2.50
- Kopi O – RM 1.50
- Kopi Susu – RM 1.80
- Milo Ais – RM 2.50
- Milo Tarik – RM 2.80
- Air Sirap – RM 1.50
- Ice Lemon Tea – RM 2.50
- Sirap Bandung – RM 1.80
- Mineral Water – RM 1.50
    `.trim(),
  },

  // Generic placeholder — a normal, ordinary Malaysian kedai makan.
  // Swap in the prospect's real name/address/menu before a live demo,
  // or add a dedicated key per prospect instead.
  generic: {
    name: "Restoran Sri Melur",
    assistantName: "Hana",
    address: "12, Jalan SS15/4D, 47500 Subang Jaya, Selangor",
    phone: "012-345 6789",
    hours: "8:00 AM – 10:00 PM, Isnin – Ahad",
    priceRange: "RM 5 – RM 15 per person",
    services: "Dine-in, Takeaway, Delivery (Grab & Foodpanda)",
    menu: `
Nasi & Mains:
- Nasi Campur (pilih 2 lauk) – RM 8.00
- Nasi Ayam Goreng – RM 7.50
- Nasi Goreng Kampung – RM 7.00
- Mee Goreng Mamak – RM 6.50
- Mee Hoon Sup – RM 6.00
- Ayam Penyet – RM 9.00
- Sayur Campur – RM 3.00

Minuman:
- Teh Ais / Teh Panas – RM 2.00
- Milo Ais – RM 2.50
- Kopi O / Kopi Susu – RM 1.80
- Air Sirap – RM 1.50
- Mineral Water – RM 1.50

Extra:
- Telur Mata – RM 1.50
- Ikan Goreng – RM 4.00
    `.trim(),
  },

  // ── Add new prospects below this line ──────────────────────
  gepuklah: {
    name: "Gepuklah by mingchuun",
    assistantName: "Hana",
    address: "No.27, Ground Floor, Jalan SS 22/11, Damansara Jaya, 47400 Petaling Jaya, Selangor",
    phone: "03-8723 8801",
    hours: "11:00 AM – 9:00 PM, Closed Mondays",
    priceRange: "RM 6 – RM 26 per person",
    services: "Dine-in only (no takeaway/delivery currently)",
    menu: `
Signature Bowls:
- Mingchuun's Bowl (Boneless Ayam Gepuk + Mushroom + Kubis + Bayam) – RM 25.90
- Boneless Ayam Gepuk (crispy boneless chicken thigh, savoury peppery crust, nasi lemak rice, sambal gajus, bayam goreng, tempeh & timun, sunny-side-up egg) – RM 18.90
- Smoked Duck Gepuk (smoked duck, nasi lemak rice, sambal gajus, bayam goreng, tempeh & timun, sunny-side-up egg) – RM 24.90
- Crispy Oyster Mushroom Gepuk (crispy oyster mushroom, nasi lemak rice, sambal gajus, bayam goreng, tempeh & timun, sunny-side-up egg) – RM 17.90

Upgrade Your Bowl:
- Extra Sunny-Side-Up Egg – RM 1.90
- Extra Bayam Goreng – RM 3.90
- Extra Boneless Chicken Thigh – RM 8.90
- Extra Crispy Oyster Mushroom – RM 7.90
- Extra Smoked Duck Breast – RM 14.90

Sides (a la carte):
- Oyster Mushroom – RM 9.90
- Kubis Goreng (Thinly Sliced Fried Cabbage) – RM 5.90
- Boneless Fried Chicken – RM 10.90
- Bayam Goreng – RM 6.90
- Sunny-Side-Up Egg – RM 2.90

Drinks:
- Ham Leng Chat (signature house drink, refreshing, great for cutting through the spiciness of the sambal) – RM 9.90
- Salted Calamansi Soda – RM 9.90

Note: Free refill on Nasi Lemak Rice & Sambal Gajus, dine-in guests only. All prices exclude service charge.
    `.trim(),
  },

  // Demo for Secret Of Louisiana At The Lake (SS7, Petaling Jaya).
  // Details and dish names come from their Google Maps listing and the eat-all-you-can
  // pasta poster. No prices are listed on purpose (the poster may be out of date), so the
  // bot tells customers staff will confirm prices. Replace `menu` once the owner shares
  // the real menu. Demo config: no tier set, so reservations are allowed.
  secret_of_louisiana: {
    name: "Secret Of Louisiana At The Lake",
    // Order, reservation and complaint alerts for this demo go to Ethan's second number
    // (+60 17-979 1132) while he screen-records the demo from +60 14-325 0453.
    alertNumbers: ["60179791132"],
    noDelivery: true,
    languageStyle: "english",
    assistantName: "Hana",
    address: "D-01, 01, Jalan SS 7/13a, SS 7, 47301 Petaling Jaya, Selangor",
    phone: "014-698 0452",
    hours: "Staff will confirm opening hours (eat-all-you-can pasta is served 11:30 AM to 3:00 PM)",
    priceRange: "RM 20 – RM 40 per person",
    services: "Dine-in and takeaway only (no delivery). Lakeside American Cajun restaurant. Table reservations are taken through WhatsApp.",
    menu: `
Popular dishes:
- Fisherman Seafood Aglio Olio
- Seafood Gumbo
- Louisiana's Style Chicken Chop
- Fresh & Wild Mushroom Soup
- Fiesta Fillet Mignon
- French Quarter Escargot
- Clam & Mussel Risotto
- Jerky Jerk Chicken
- Mango & Smoked Duck Salad
- Fiery Soft Shell Crab Pasta
- Sweet Corn & Crab Soup
- Chip & Salsa
- Buffalo Wings
- Smoked Salmon Pizza
- Roasted Chili Smoked Duck Pizza
- Smoked Duck Chili Spaghetti
- Creole Grilled Seafood Platter
- Garlic Toast Bread

Eat-All-You-Can Pasta (11:30 AM to 3:00 PM). Choose from:
Mexican Aglio Olio, Chicken Smoked Sausage, Beef Bolognaise, Spinach Tortellini, Chicken Carbonara, Creamy Pesto Fish, Cajun Garlic Shrimp, Vongole Clam, Pasta Chicken Meatball, Chicken Gravy Lasagna, Chili Smoked Duck, Penne Baked Turkey Ham, Chicken Bolognaise, Broccoli Fettuccine, Macaroni & Cheese (new).
Free flow: ice lemon tea, soup of the day, garlic toast, garden green salad, brewed coffee and tea, potato salad, and one cup of ice cream.
Buffet rules: strictly no sharing; children are priced by height; a surcharge applies on weekends and public holidays; wastage is charged by weight; prices are subject to SST and service charge.

Prices are NOT listed here. Do not quote any price. If asked, say the team will confirm current prices.
    `.trim(),
  },

  // Demo for JDV Cafe (joie de vivre). Dish names, descriptions and prices come from the
  // menu photos on their Google Maps listing (breakfast, Eastern Symphony, mains,
  // appetisers, lunch @13, coffee, desserts). The Cool Concoctions page is from the May 2025
  // photo, so its prices may be out of date. Address is not on the menu photos, so the bot
  // tells customers staff will confirm it. Demo config: no tier set, so reservations are
  // allowed; alerts go to Ethan's second number while he screen-records from 014-325 0453.
  jdv: {
    name: "JDV Cafe",
    alertNumbers: ["60179791132"],
    noDelivery: true,
    languageStyle: "english",
    assistantName: "Hana",
    address: "Staff will confirm the address",
    phone: "012-653 8368",
    hours: "Open daily. Breakfast 8:00 AM to 11:30 AM; lunch and dinner food 11:30 AM to 10:00 PM; desserts 11:30 AM to 10:00 PM (Sunday to Thursday) or 11:00 PM (Friday, Saturday, public holidays). Staff will confirm public holiday hours.",
    priceRange: "RM 13 – RM 30 per person",
    services: "Cafe serving Western, Malaysian and Asian dishes, coffee and desserts. Dine-in and takeaway through WhatsApp (delivery is not handled here). Table reservations can be requested and staff will confirm. Cakes need 3 to 4 working days' notice. Event and catering packages are available through the team.",
    menu: `
SUNRISE SELECTIONS (daily 8:00 AM to 11:30 AM)
Classics: My Brekkie RM26 (sausages, chicken roll, salami, sunny egg, salad, hash, garlic bread); Upgrade to Full English Breakfast (for two) RM45; Croissant Scrambled Eggs (V) RM15; Classic French Toast RM14 (signature); Croque Monsieur "Mr Crispy" RM14 (chicken ham and cheese hot sandwich); Croque Madame "Mdm Crispy" RM17 (Mr Crispy with a sunny side up egg); Egg Benedict NYC RM19 (signature; upgrade to Royale RM25)
JDV Artisan Sandwiches (stuffed croissant or ciabatta, choose a filling): Grilled Chicken with Homemade Sauce RM17; Mushroom & Cheese RM14; Crunchy Tuna RM17. Upgrade any ciabatta to sourdough +RM2 per slice.
Avocado Orange Poached Eggs on Toast RM20 (signature; avocado orange mash, poached eggs, ciabatta); JDV Club Sandwich RM19 (eggs, chicken, prawns or tuna, nachos); Spanish Tomato Smoked Duck Avocado Toast RM20 (cherry tomatoes, avocado, smoked duck, ciabatta)
Egg-cellent Mornings: Souffle Omelette (V) RM15 (signature); The Fun-ghi Omelette (V) RM19 (cheese and mixed mushrooms). Eggs a la carte: Scrambled RM7, Sunny Side Up RM3, Poached RM4, Hard-boiled RM3
Flavours of Malaysia: Nasi Lemak Klasik RM13 (santan rice, sambal, egg, cucumber; spicy); Roti Bakar RM8 (Hainanese toast bread, kaya and butter); Sambal Sunrise RM8 (sunny side up with turmeric, ham, sambal on toast; spicy); Malaysia Hashbrown RM8 (Malaysian-spiced crispy hashbrown; spicy)
Pastries & Breads: Buttered Sourdough RM13; Whole Loaf Sourdough RM18; French Croissant RM8 (served with butter); Mini Pies RM6 (ask the crew which are available); Masala Puffs RM4.50 (1 for RM4.50, 2 for RM8)
Add-ons: Chicken RM14 (Kapitan or Rendang); Sausage RM7.50 (smoked chicken sausage, bratwurst or barbeque); Hashbrown (2pcs) RM7; Side Salad RM5; Sauteed Mushroom RM6; Santan Rice RM4; Sambal RM3; Kaya / Butter RM2

EASTERN SYMPHONY (daily and public holidays 11:30 AM to 10:00 PM)
South & Southeast Asian: Melaka Nyonya Nasi Lemak (signature; butterfly pea coconut rice, homemade sambal, nyonya acar; spicy): Rendang Chicken RM23, Kapitan Chicken RM23, Shrimps RM23 or Seabass RM29; Biryani Dum Chicken Tikka Masala RM25 (aromatic basmati rice; spicy); Buttermilk Chicken RM24 (spicy buttermilk curry, butter rice, sunny egg)
East Asian Inspired: Signature Chicken Chop Rice RM21 (crispy chicken chop, rice, black pepper or brown gravy); Tori Paitan Spaghetti Broth RM19 (Japanese chicken broth, Italian spaghetti); Yakiniku Chicken Rice RM19 (Japanese BBQ chicken, butter rice, sunny egg, salad)
Add-ons: same as the Sunrise add-ons above

MAIN COURSES (daily and public holidays 11:30 AM to 10:00 PM). All pasta uses imported Italian pasta, cooked al dente.
Classic Italian Pasta: Traditional Carbonara RM26 (signature; eggs, parmesan, smoked duck); Pesto Spaghetti RM25 (fresh organic sweet basil, garlic, EVOO); Aglio Olio (V) RM23 (add spicy shrimps for RM26); Cacio e Pepe (V) RM23; Seafood Marinara RM30 (tomato-based with seafood); Spaghetti Bolognese RM26 (chicken) or RM28 (beef)
Creamy Pasta: Smoked Salmon Spaghetti RM24; Mac & Cheese (V) RM24
Fusion Pasta: Ocean Lemak Pasta RM26 (homemade lemak cream, seafood)
Risotto: Mushroom Risotto (V) RM24

LUNCH & DINNER DELIGHTS (daily and public holidays 11:30 AM to 10:00 PM)
Hearty Mains: Pan Seared Chicken Chop RM26 (boneless chicken chop, mash, seasoned vegetables; sauce Honey Mustard or BBQ); Chicken Parmigiana RM27 (signature); Classic Chicken Kiev RM26 (new; with mash); Chicken Escalope RM26 (new; lemon caper sauce); Grilled Paprika Lamb Chop RM38 (new; mash, black pepper); Grilled Salmon with Lemon Capers Sauce RM50; Seabass Ratatouille or Salsa RM34 (signature); Fish & Chips RM26 (breaded perch fillet, fries, tartare sauce, side salad)

APPETISERS (daily and public holidays 11:30 AM to 10:00 PM)
Soup, Stew & Salad: Roast & Smoke Salad RM24 (smoked duck, roast chicken, egg, mixed greens, citrus dressing); Bouillabaisse RM24 (signature; French seafood stew, saffron tomato base, garlic toast); Jicama Pesto Salad (V) RM17 (signature); Truffle Oil Wild Mushroom Soup (V) RM16; Spiced Tomato Soup (V) RM15 (spicy)
Bites & Sides: Chicken Wings RM22 (Soy Garlic, Korean BBQ (spicy) or American Buffalo (spicy)); Jalapeno Bombs (V) RM19 (signature; cream cheese stuffed jalapenos; spicy); Rainbow Nachos (V) RM18 (add chicken ragu RM22 or beef ragu RM25); Buttered Sourdough (V) RM13; Garlic Bread (V) RM9; Onion Rings (V) RM15; Crispy Fries (V) RM13; Truffle Oil Mash Potato (V) RM16; Eggplant Parmigiana (V) RM18

LUNCH @ 13 (Monday to Friday work days, 12:00 PM to 3:00 PM): every item RM13 and includes a fresh lime juice. Not valid with Grab Dine-Out or other promotions.
Choose: Aglio Olio (V); Black Pepper Spaghetti; Sambal Spaghetti; JDV Signature Chicken Chop Rice; Yakiniku Chicken with Rice; Sweet & Sour Fish or Chicken with Butter Rice; Beef Tenderloin Scallion with Butter Rice
Upgrade your drink +RM5: Americano (hot or iced), Long Black (hot or iced), Black Oolong (hot), Japanese Barley Tea (hot), Mango & Bergamot, Spice & Citrus Black Tea. Upgrade +RM8: Flat White or Piccolo (hot), Latte or Cappuccino (hot or iced).
Make it special: Garlic Bread +RM4; Side Salad +RM5; Soup of the Day +RM8

COFFEE (H = hot, C = cold; beans roasted by a European master roaster)
The Americas: Americano H8 C9; Peanut Butter Latte H16 C17 (signature); Cafezinho (Brazil) H10; Cubano Espresso H9; Cubano Latte H13
Asia Pacific: Long Black H8 C9; Flat White H11; Piccolo H11; Vietnamese Egg Coffee H15 (signature); JDV Coffee C16 (maple and caramel over iced coffee); Latte de Palma H15 C16 (Gula Melaka); Lifestyle Kopi-O H9; Kopi Susu H12; add 2 pcs cream crackers RM2
Icy Coffee Escapes: Freddo Cappuccino RM14; Twisted Shakerato RM14; Affogato RM18 (signature); Caffe Glace RM18; Melbourne Iced Coffee C19
European Classics: Cafe au Lait H14; Espresso RM8; Caffe Latte H12 C13; Cappuccino H12 C13; Espresso Macchiato H9; Latte Macchiato H12 C13; Cortado H13
Specialty: Einspanner Vienna Coffee H17; Breve Latte H13; Caffe con Leche "Dalgona" H14 C16; Alcohol-Free Irish Coffee H16; Butterscotch Latte H16 C17 (signature)
Chocolate Coffee: Bicerin H17 (signature); Marocchino H18 C19; Mocha H16 C17
Milk upgrades: soy, almond or oat +RM2 (70ml); fresh milk +RM1 (70ml); whipped cream +RM3

COOL CONCOCTIONS (prices from the May 2025 menu, staff will confirm)
Sparkling Sensation: Golden Peach Pop RM13; Pea Tea Sunrise RM14; Grape Rose Fizz RM13; Lemon Plum Fizz RM13; Berry Fizz RM13
Tea Fruit Serendipity: Floral Jasmine RM12; Berry Oolong RM12; Peach Glow Genmaicha RM13; Plumpy Genmaicha RM13; Pearl Jasmine RM12
Coffee Dreamscape: Citrus Espresso RM12; Sunrise Cold Brew RM15; Spiced Espresso RM15; Garden Bloom RM12
Frappe: Double Cookies Frappe RM19; JDV Espresso Frappe RM17; Berry Lemonade RM16

AFTER DINNER DELIGHTS (Sunday to Thursday 11:30 AM to 10:00 PM; Friday, Saturday, public holidays 11:30 AM to 11:00 PM)
Sweet Temptation: Dessert of the Day RM12 (ask the crew for availability); Mini Brownies with Ice Cream RM12; Almond Flan RM12; Croffle RM17 (with brown sugar, maple syrup or chocolate sauce); Vanilla Gelato RM16
JDV Artisan Cakes (subject to availability): Keto Dark Chocolate, Gluten-Free Burnt Cheesecake, Snowy Cheesecake, Keto Carrot & Walnut Cake. Cake prices are not listed. For cake reservations allow 3 to 4 working days.

CELEBRATIONS & EVENTS: event management, birthday and anniversary celebrations, corporate and networking sessions, offsite catering, emcee services, event decorations and catering packages, personalised to the customer's needs and budget. Staff will plan and confirm event details.

(V) means vegetarian. Only call a dish a signature if it is marked signature above. Do NOT call any other dish popular, a bestseller or a favourite. When asked for recommendations, suggest a few dishes neutrally by taste or type and ask what the customer likes.
Cake prices are not listed. Do not quote a cake price. Say the team will confirm.
    `.trim(),
  },

  // Demo for Sun Thai Food (Sunway Mentari outlet; the group runs a few branches).
  // Dish names, codes and prices come from the menu photos on their Google Maps listing
  // (Oct 2025 menu: Top 10, Rice, Appetizer, Salad, Chicken & Beef, Fish, Noodle, Mama Mee). Extra vegetables, soups, desserts and drinks come from their Foodpanda listing without prices, because Foodpanda prices run higher than in-store.
  // Hours, reservation form details and the 15-minute table hold come from their WhatsApp
  // Business greeting.  Phone and
  // exact address are not set. Demo config: no tier set, so reservations are allowed; alerts go
  // to Ethan's second number while he screen-records from 014-325 0453.
  sun_thai: {
    name: "Sun Thai Food",
    alertNumbers: ["60179791132"],
    noDelivery: true,
    languageStyle: "english",
    assistantName: "Hana",
    address: "Sunway Mentari (staff will confirm the exact address)",
    phone: "our outlet",
    hours: "Open daily, 11:00 AM to 12:00 AM (midnight).",
    priceRange: "Most single dishes RM 12 – RM 30; whole fish RM 55",
    services: "Thai restaurant. Dine-in and takeaway through WhatsApp (delivery is not handled here). Table reservations: the assistant collects name, date, time and number of guests (the customer's WhatsApp number comes with the request), the outlet manager confirms the booking, and tables are held for 15 minutes. The group has several outlets; this assistant is for the Sunway Mentari outlet.",
    menu: `
Prices are in RM and are not inclusive of SST and tax. Photos on the menu are for illustration only. Chef's recommendation is marked "chef's rec". Spice level: (spicy), (hot), (extra hot).

TOP 10 RECOMMENDED
Tom Yum Soup (chef's rec, spicy), small or big: Mixed chicken and seafood 001 S RM32.00 / 002 B RM52.00; Chicken 003 S RM28.00 / 004 B RM48.00; Seafood 005 S RM32.00 / 006 B RM52.00
Steam Siakap Garlic Lemon 060 RM55.00 (chef's rec, extra hot); Pad Thai 100 RM17.90 (chef's rec); Pad Kra Pao with Rice 090 RM14.90 (chef's rec, spicy); Mango Sticky Rice 120 RM12.00 (chef's rec)
Drinks: Thai Coke 850 RM8.90 (chef's rec); Thai Coconut 808 RM9.90 (chef's rec); Thai Milk Tea 801 RM7.90 (chef's rec); Thai Green Milk Tea 802 RM7.90 (chef's rec); Mango Ice Blended 830 RM10.90 (chef's rec)

RICE
Tom Yum Fried Rice (Seafood) 080 RM13.90 (chef's rec, spicy); Salted Fish Fried Rice 082 RM13.90; Thai Belacan Fried Rice 083 RM18.90 (spicy); Seafood Fried Rice 084 RM16.90; Pineapple Fried Rice (Seafood) 081 RM17.90 (chef's rec)
Stir Fried Petai Chicken with Rice 096 RM14.90 (spicy)
Pad Kra Pao with Rice (chef's rec, spicy): Chicken 090 RM14.90, Beef 091 RM15.90
Pad Kreng Keng with Rice (chef's rec, spicy): Chicken 092 RM14.90, Beef 093 RM15.90
Fried Garlic Chicken or Beef with Rice: Chicken 094 RM14.90, Beef 095 RM15.90
Thai Sauce Chicken Chop or Fish Fillet with Rice (new): Chicken 097 RM14.90, Fish Fillet 098 RM15.90
Sweet & Sour Chicken Chop or Fish Fillet with Rice (new, spicy): Chicken 099 RM14.90, Fish Fillet 109 RM15.90
Add-ons: White Rice 126 RM3.00; Fried Egg 127 RM2.00

APPETIZER
Thai Fish Cake 114 RM11.90; Thai Style Appetizer Platter 116 RM34.90 (chef's rec); Fried Spring Roll 110 RM11.90; Pandan Chicken 111 RM19.90 (chef's rec); Thai Prawn Cake 113 RM26.90 (chef's rec); Chicken Wing 112 RM15.90; Fried Tofu with Thai Sauce 115 RM11.90 (spicy); Joo Prawn Filling 118 RM29.90 (new); Joo Crab Filling 117 RM32.90 (new)

SALAD
Mango Salad 070 RM15.90 (spicy); Mango Salad (Catfish) 071 RM18.90 (spicy); Salad (Mixed Seafood) 072 RM22.90 (spicy)

CHICKEN & BEEF
Tom Kha Gai Chicken 007 RM19.00; Green Curry Chicken 008 RM22.90 (chef's rec, spicy); Pad Kra Pao Chicken with Century Egg 048 RM18.90 (chef's rec, spicy)
Pad Kra Pao (chef's rec, spicy): Chicken 040 RM17.90, Beef 041 RM18.90
Pad Kreng Keng (chef's rec, spicy): Chicken 042 RM17.90, Beef 043 RM18.90
Stir Fried Chicken with Cashew Nut 044 RM17.90 (spicy); Fried Garlic Chicken 045 RM17.90 (chef's rec); Fried Garlic Beef 046 RM18.90
Stir Fried Chicken with Thai Sauce 049 RM21.90 (new, spicy); Thai Sauce Chicken Chop 171 RM21.90 (spicy); Sweet and Sour Chicken Chop 173 RM21.90 (spicy)
Cassovoled Glass Noodle Stir Mix with Chicken 180 RM18.90 (new, hot); Cassovoled Glass Noodle Stir Mix with Beef 181 RM19.90 (new, hot)

FISH (siakap dishes are whole fish)
Steam Siakap Garlic Lemon 060 RM55.00 (chef's rec, extra hot); Steam Siakap Tecau 066 RM55.00 (new)
Deep Fried Siakap RM55.00 each: Thai Chilli Sauce 061 (chef's rec, spicy); Mango Salad 062 (chef's rec, hot); Fish Sauce 063; Kaeng Som 064 (extra hot); Thai Sweet & Sour 065 (chef's rec, spicy); Spicy Soy Sauce 069 (new, spicy)
Stir Fried Dory Fish with Thai Sauce 067 RM21.90 (new, spicy); Ming Pla 068 RM65.00 (new, spicy); Thai Sauce Fish Fillet 170 RM21.90 (spicy); Sweet and Sour Fish Fillet 172 RM21.90

NOODLE
Stir Fried Glass Noodle with Tom Yum (Seafood) 104 RM22.90 (chef's rec, spicy); Stir Fried Glass Noodle with Seafood 105 RM19.90; Thai Green Curry Laksa 103 RM25.90 (chef's rec, spicy); Pad Thai (Seafood) 100 RM17.90 (chef's rec); Pad See Ew 102 RM17.90 (chef's rec); Rad Na (Seafood) 101 RM14.90
Tofu Soup with Glass Noodle: Small 107 RM12.90, Big 108 RM14.90; Tom Yum Soup Glass Noodle (Chicken) 106 RM17.90 (chef's rec, spicy)

MAMA MEE
Combo Seafood Chicken Meat Ball 133 RM26.90 (chef's rec, spicy); Chicken Meat Ball 130 RM18.90 (spicy); Seafood 131 RM22.90 (spicy); Fish Ball & Chicken Meat Ball 132 RM21.90 (spicy)

Only call a dish a chef's recommendation if it is marked above. Do NOT call any other dish popular, a bestseller or a favourite. When asked for recommendations, suggest a few dishes neutrally by taste or type and ask what the customer likes.
MORE DISHES AND DRINKS (names from the Foodpanda menu; in-store prices are NOT known, so quote NO price for any item in this block)
Soup: Kaeng Som with egg 009
Vegetables (stir-fried): Kailan with Oyster Sauce 030; Kailan with Salted Fish 031; Bean Sprouts with Oyster Sauce 032; Bean Sprouts with Salted Fish 033; Kangkung with Oyster Sauce 034; Kangkung with Salted Fish 035; Stir-Fried Mixed Vegetable 036; Stir-Fried Cabbage with Fish Sauce 037
Desserts: Fresh Fruit Bowl 122; Thai Longcong 123; Red Bean Coconut Dessert 124; Rainbow Jelly 125; Mixed Fresh Fruit 128
Drinks: Lime Juice 803; Pandan Drink 807; Lemongrass 806; Watermelon Juice 810; Orange Juice 811; Apple Juice 812; Carrot Juice 813; Pineapple Juice 814; Iced Lime Tea 809; Thai Logan 815; Pink Soda 821; Green Soda 822; Plum Soda 823; Passion Fruit Soda 824; Rose Sakura Soda 825; Coconut Ice Blended 831; Iced Coffee 860; Iced Chocolate 861; Chocolate Oreo Blended 832; Thai Vita Chocolate 853; Thai Vita Milk 854; Fanta 851; Coke 855; 100 Plus 856
The full menu also has set meals, set with rice, omelettes and more fried rice and noodle dishes that are not listed here. If asked, say the team will confirm what is available and the price.
For any item with no price above: say the team will confirm the price, never guess one. When totalling an order, add up only the priced items and say the team will confirm the final total.
If asked about something not listed anywhere, say the team will confirm what is available and the price. Do not invent dishes or prices.

HOUSE RULES FOR THIS RESTAURANT
- Write plain text only. Never use asterisks, bold, underscores or any other markdown in a reply, because WhatsApp shows them as stray symbols. When you confirm a reservation or an order, write it as normal sentences or a simple dash list with no symbols around the words.
- Ask "spicy or not spicy?" only for savoury dishes (rice, noodles, soups, stir-fries, salads, fish, appetizers). Never ask it for drinks, desserts, white rice or fried egg.
- Prices are before SST and tax. If you give a total, say it is before SST and tax and that the team will confirm the final bill.
- Halal status, ingredients, allergens (peanuts, shellfish and so on), portion sizes and waiting times are not on the menu. Never guess them. Say the team will confirm. Do not say the food is halal or not halal.
- Reservations are only for 11:00 AM to 12:00 AM. If the customer asks for a time outside opening hours, say we are not open then and offer a time within opening hours. For groups of 10 or more, still take the request and say staff will check if the group can be seated. When the request is passed on, tell the customer tables are held for 15 minutes.
- To change or cancel an existing reservation: you cannot do it yourself, so say you will pass it to staff. Collect the name, the original date and time, and the change, then end with [RESERVATION_REQUESTED: CHANGE or CANCEL - <name>, <pax> pax, <original date time> to <new date time, or cancelled>].
- Takeaway pre-orders for a later pickup time are fine: take the order and the pickup time, and put the pickup time in the [ORDER_CONFIRMED: ...] line.
    `.trim(),
  },

  // Demo for Nick's Grill & Kitchen (Putra Heights, Subang Jaya).
  // Address, phone, hours, menu and prices come from their Google Maps listing (menu
  // images, Jul 2026) and their lunch / office-delivery posters. Group reservation
  // requests are enabled for the demo (no tier set); staff confirm every booking.
  nicks_grill: {
    name: "Nick's Grill & Kitchen",
    languageStyle: "english",
    assistantName: "Hana",
    address: "17G, Jalan Putra Mahkota 7/6b, Putra Heights, 47650 Subang Jaya, Selangor",
    phone: "018-381 4255",
    hours: "Wednesday to Monday, lunch 12:00 PM to 3:00 PM and dinner 5:00 PM to 10:00 PM (Saturday dinner until 12:00 AM). Closed on Tuesdays.",
    priceRange: "RM 20 – RM 40 per person",
    services: "Dine-in and takeaway. Free office lunch delivery in Putra Heights only, for 5 orders and above (pre-order for your team). Serves both vegetarian and non-vegetarian food. Group and birthday reservations can be requested and staff will confirm.",
    menu: `
LUNCH SETS (Wednesday to Monday, 12:00 PM to 2:30 PM, free drink with every set):
- Local Favourites RM12.90: Nasi Goreng Ayam / Vegetarian Fried Rice / Spicy Masala Sausages & Egg
- Pasta Favourites RM16.90 (veg or non-veg): Aglio e Olio / Spicy Arrabbiata / Creamy Tomato Pasta
- Chicken Perattal RM18.90 (with rice or toasties)
- Grilled Chicken Chop RM23.90 (original or BBQ)
- Mutton Masala Fried Rice RM23.90 (veg or non-veg)
Lunch set prices are nett, inclusive of 10% service charge, no SST.
Do NOT call any dish popular, a bestseller, a favourite or a crowd pleaser. The menu does not say which dishes sell best. When asked for recommendations, suggest a few dishes neutrally by taste or type (for example spicy, mild, vegetarian, good to share) and ask what the group likes.
FREE OFFICE LUNCH DELIVERY: Putra Heights only, for 5 orders and above, pre-order for your team, free drink with every set. Delivery is ONLY for this. Otherwise it is dine-in or takeaway.
If the customer has already said it is an office or team pre-order in Putra Heights for 5 or more orders, treat the order as FREE DELIVERY. Do NOT ask "dine-in or takeaway". Instead ask for the delivery address and the delivery time, then confirm.
Use plain English only. Say "spicy or not spicy", never "tak pedas" or other Malay words.

STARTERS: S1 Spicy Anchovies with Onions RM15.90; S2 Spicy Masala Sausage with Eggs RM13.90; S3 Chicken 65 RM15.90; S4 Spicy Chicken Perattal with Toasties RM21.90; S5 Spicy Mutton Perattal with Toasties RM27.90; S6 Chicken Popcorn (spicy or original) RM15.90; S7 Chicken Nuggets RM12.90; S8 French Fries RM9.00; S9 Fried Enoki Mushroom (spicy or original) RM12.90; S10 Fish Fingers RM20.90; S11 Chicken Wings RM15.90

CHOPS (choice of blackpepper or mushroom sauce): C1 Crispy Chicken Chop RM25.90; C2 Grilled Chicken Chop (original or BBQ) RM27.90; C3 Grilled Lamb Chop RM33.90
BURGERS: B1 Crispy Chicken Burger (original or BBQ) RM25.90; B2 Grilled Chicken Burger RM24.90; B3 Fish and Chips RM30.90

INDIAN MASALA MOSAIC: I1 Chicken Masala Fried Rice RM21.90; I2 Mutton Masala Fried Rice RM26.90; I3 Chicken Satti Soru (claypot) RM22.90; I4 Mutton Satti Soru (claypot) RM26.90; I5 Spicy Chicken Perattal with Rice RM20.90; I6 Spicy Mutton Perattal with Rice RM27.90

PASTA: Q1 Chicken Alfredo RM21.90; Q2 Chicken Spicy Arrabbiata RM19.90; Q3 Chicken Creamy Tomato RM16.00; Q4 Chicken Buttermilk RM18.90; Q5 Chicken Creamy Salted Egg RM19.90; Q6 Chicken Aglio e Olio RM18.00
PIZZA: P1 Hawaiian Chicken RM23.90; P2 Mutton Varuval RM26.90; P3 Chicken BBQ RM24.90; V6 Margherita (vegetarian) RM21.90

VEGETARIAN: V1 Vege Alfredo Pasta RM19.90; V2 Vege Aglio e Olio RM17.00; V3 Vege Buttermilk Pasta RM19.90; V4 Vege Creamy Salted Egg Pasta RM19.90; V5 Vege Spicy Arrabbiata RM19.90; V6 Margherita Pizza RM21.90; V7 Vege Creamy Salted Egg with Rice RM19.90; V8 Vege Chicken Buttermilk with Rice RM19.90; V9 Vegetarian Fried Rice RM13.00; V10 Vege Mutton Masala Fried Rice RM22.90; V11 Vege Chicken Masala Fried Rice RM22.90; V12 Spicy Vege Chicken Perattal with Toasties or Rice RM21.00; V13 Spicy Vege Mutton Perattal with Toasties or Rice RM25.00; V14 Vege Burger RM16.00

KID'S MEAL RM9.90 (served with a drink, Yakult or chocolate milk): K1 Mac & Cheese; K2 Alfredo Pasta; K3 Creamy Tomato Pasta; K4 Nuggets with Fries; K5 Sausages with Fries

BEVERAGES: W1 Honey Lemon RM5.90; W2 Lemon Juice RM3.00; W3 Ice Water RM1.00; W4 Warm Water RM0.50; W5 Infused Water RM2.00; Fresh Juices RM14.90 each (J1 Apple, J2 Orange, J3 Watermelon); Milkshakes RM16.90 each (M1 Vanilla, M2 Strawberry, M3 Chocolate, M4 Oreo)
    `.trim(),
  },

  // Catering demo for Golden Food Caterer (Taman Perindustrian Jaya, PJ).
  // businessType: "catering" switches the bot from meal ordering to EVENT ordering:
  // no spicy/dine-in questions, collects event date/pax/venue/dietary needs, never
  // quotes prices or holds dates, and skips the 30-minute "was the food okay?" follow-up.
  // NOTE: address, phone and the one named dish come from their Google Maps listing and
  // flyer. Replace `menu` with the owner's real packages/prices once he shares them.
  golden_caterer: {
    name: "Golden Food Caterer",
    businessType: "catering",
    languageStyle: "english", // English-first replies, English alerts and fallbacks
    assistantName: "Hana",
    address: "26, Jalan TPJ 10, Taman Perindustrian Jaya, 47200 Petaling Jaya, Selangor",
    phone: "019-649 2944",
    hours: "Office opens 9:00 AM (staff will confirm exact hours and any public holiday changes)",
    priceRange: "Quoted per event, depending on number of pax and menu",
    services: "Event catering with 40 years of experience, for celebrations and corporate or family events, including Indian and temple weddings (lunch or dinner). Buffet setup available.",
    menu: `
Known favourite:
- Keema Chicken Balls

TEMPLE WEDDING / INDIAN WEDDING MENU (lunch or dinner). The customer chooses dishes from each line below:
- Rice: Biryani Rice / White Rice
- Gravy and curry: Sambar / Veg Dalcha / Veg Kurma
- Tahu Sambal / Kicap / Varuval
- Cabbage Koothu / Parangikai Perattal
- Brinjal Sweet & Sour / Thimin Raita
- Inji Puli / Manga Sambal
- Appalam / Payasam
- Drinks: Lemon juice / Plain water
When a customer mentions a temple wedding, Indian wedding or similar, offer this menu, ask whether it is lunch or dinner, and ask which dishes they prefer from each line. Do NOT quote any per-pax price or promo for it, even if the customer has seen one on a flyer or online; say staff will confirm current pricing in the quotation.

Menu and packages are customised for each event. Staff will suggest dishes and prepare a quotation based on the number of pax, the type of event and the customer's budget.
Do not invent dishes, packages or prices that are not listed here. If a customer asks for specific dishes or prices, say staff will send the menu and quotation.
    `.trim(),
  },

  // Demo config for The Qiū Dining (Bukit Tinggi, Bentong, Pahang), linked to the Shizuku Coffee / Q Dining owner.
  // Menu transcribed from photos of the printed "AM Picks" and beverage cards. Some other menu photos show
  // higher prices on handwritten stickers (pizzas, sourdoughs, cheese toast), so confirm current prices
  // with the owner before showing this to him. noDelivery: Google lists dine-in and takeaway only.
  qiu_dining: {
    name: "The Qiū Dining",
    noDelivery: true,
    languageStyle: "english", // English-first replies with a little Malay mixed in
    assistantName: "Hana",
    address: "Geran Mukim 7509, No. Lot 28208, Bukit Tinggi, 28750 Bentong, Pahang",
    phone: "012-945 9455",
    hours: "Closes at 7:00 PM (staff will confirm opening hours)",
    priceRange: "RM 20 – RM 40 per person",
    services: "Dine-in and takeaway only (no delivery). Cafe in a nature setting in Bukit Tinggi.",
    menu: `
Malaysian Love:
- Nasi Lemak Fried Chicken (coconut rice, crispy spiced fried chicken, ikan bilis, kacang tanah, cucumber, sambal, egg) – RM 20
- Nasi Lemak Fried Sotong (golden fried sotong, coconut rice, ikan bilis, kacang tanah, cucumber, sambal, egg) – RM 26
- Nasi Lemak Fried Prawn (fried prawn meat, coconut rice, ikan bilis, kacang tanah, cucumber, sambal, egg) – RM 20

Oven-Loved Pizzas (10"):
- Classic Cheesy Delight (generous layer of gooey, melty cheese) – RM 22
- Chicken & Mushroom Medley (juicy chicken and earthy mushrooms on rich tomato sauce and cheese) – RM 28
- Ocean's Harvest Pizza (seafood toppings) – RM 30
- The Hawaiian's (sweet pineapple and savory ham) – RM 28

Flavors From The Wok:
- Tomyum Shrimp Fried Rice (fried rice with prawn meat, spring onions, tomyum flavors, egg) – RM 20
- Thai Basil Fried Rice (minced chicken, Thai basil, chilli padi, sunny-side-up egg) – RM 18

Bold N Spicy (each served with mashed potato, Pataje Joppie, cherry tomatoes, cucumber and purple cabbage cream):
- Chilli Lime Chicken Chop – RM 26
- Cumin Chicken Chop – RM 26
- Spicy Mala Chicken Chop – RM 26

Street Tacos:
- Crispy Chick Taco (golden fried chicken, cucumber, sambal mayo, soft taco) – RM 22
- Smokin' Quack Taco (smokey duck, cucumber, spicy sambal mayo, soft taco shell) – RM 20
- Sizzling Sausage Taco (juicy sausage, cucumber, creamy sambal mayo, soft taco) – RM 20

Artisanal Sourdoughs:
- Mushroom Melt Sourdough (shiitake mushrooms, mozzarella, cheddar, with straight-cut fries) – RM 26
- Smoky Peach Sourdough (smoked duck, scrambled egg, peach, honey mustard sauce) – RM 22
- Prawn & Peach Delight (scrambled egg, prawns, sweet peach, honey mustard sauce) – RM 26
- Sunny Sourdough (scrambled eggs on toasted sourdough, with straight-cut fries) – RM 24
- Ultimate Cheese Toast (sourdough stuffed with mozzarella and cheddar, with crispy fries) – RM 18

Morning Fix:
- The AM Spread (sourdough, scrambled eggs, chicken sausage, hashbrown, shiitake mushrooms) – RM 30
- Classic Kaya Toast Set (Hainan toast with butter and kaya, soft-boiled eggs) – RM 14

Sides:
- Arabiata Chicken Skewers (with red onion, capsicum, Beijing cabbage, Pataje Joppie sauce) – RM 22
- Crispy Sweet Potato Fries (with zesty Pataje Joppie sauce) – RM 20
- Breaded Scallop Bites (6 pcs, with Pataje Joppie sauce) – RM 22
- Classic Fries (with Pataje Joppie sauce) – RM 18

Classic Coffee (iced or hot): White – RM 13, Black – RM 11, Rose Latte – RM 14, Caramel Latte – RM 14, Mocha – RM 14
Chocolate / Matcha (iced or hot): Chocolate – RM 15, Matcha Latte – RM 15, Matcha Tea – RM 15
Soda: Peach Mango – RM 13, Passion Peach – RM 13, Strawberry Lychee – RM 13, Lychee Passion – RM 13
Juice: Orange – RM 15, Lemonade – RM 15, Apple – RM 15
Iced Tea: Lychee Rose – RM 16, Lemon – RM 16, Passion Strawberry – RM 16, Peach Orange Plum – RM 16
Hot Tea: English Breakfast – RM 14, Kiwiberry Oolong – RM 14, Lemongrass Ginger – RM 14, Earl Grey – RM 14
Curated Drinks: Autumn Leaves – RM 18, Matcha Cloud – RM 18, Fireworks – RM 22, Coffee Zest – RM 18

Desserts: Cakes of the month (customers can ask the servers or check the counter for this month's special cakes).
    `.trim(),
  },

  // Demo clinic (fictional, for trying the clinic booking flow). Built from clinic_bot_template.js.
  // Every name, price and doctor below is made up for the demo; a real clinic is onboarded by filling
  // CLINIC_VALUES in clinic_bot_template.js.
  generic_clinic: buildClinicConfig({
    clinic_slug: "generic_clinic",
    clinic_name: "Sunrise Dental Clinic (Demo)",
    clinic_type: "dental",
    clinic_phone: "03-0000 0000 (demo number)",
    admin_alert_numbers: ["60179791132"],
    assistant_name: "Hana",
    location_and_parking: "Demo address, Petaling Jaya. Free parking in front of the shoplot, plus a public car park behind.",
    operating_hours: "Mon to Fri 10:00 AM to 7:00 PM, Sat 9:00 AM to 4:00 PM. Closed Sunday and public holidays.",
    treatment_price_list: "Consultation: RM50\nScaling & polishing: from RM120\nTeeth whitening: from RM450\nBraces (metal, ceramic, clear aligners): from RM3,500\nFillings: from RM80",
    doctor_schedule: "Dr Lim: Mon, Wed, Fri 10:00 AM to 6:00 PM\nDr Aisha: Tue, Thu 10:00 AM to 7:00 PM, Sat 9:00 AM to 3:00 PM",
    booking_collection_flow: null,
  }),

  // dyamu_tomyam: {
  //   name: "Dyamu Tomyam 4",
  //   assistantName: "Hana",
  //   address: "...",
  //   phone: "...",
  //   hours: "...",
  //   priceRange: "...",
  //   services: "Dine-in, Takeaway, Delivery (Grab)",
  //   menu: `
  // - Tomyam Ayam – RM X
  // ...
  //   `.trim(),
  // },
};

// Demo is pinned to Golden Food Caterer (was qiu_dining). To switch demos again, change this key (or use
// process.env.DEMO_RESTAURANT_ID || "generic" to go back to the env-var setup).
const DEMO_ID = "sun_thai";
const RESTAURANT = RESTAURANTS[DEMO_ID] || RESTAURANTS.generic;


if (!RESTAURANTS[DEMO_ID]) {
  console.warn(`⚠️ DEMO_RESTAURANT_ID="${DEMO_ID}" not found in RESTAURANTS — falling back to "generic".`);
}
console.log(`🏪 Fallback/demo restaurant: ${RESTAURANT.name} (key: ${DEMO_ID})`);

// ── Multi-tenant routing: which restaurant does this number belong to? ──
// Build once at startup: Meta phone_number_id -> restaurant config,
// for every client who has been given their own WhatsApp number.
const PHONE_ID_TO_RESTAURANT = {};
for (const r of Object.values(RESTAURANTS)) {
  if (r.phoneNumberId) PHONE_ID_TO_RESTAURANT[r.phoneNumberId] = r;
}
const liveClientCount = Object.keys(PHONE_ID_TO_RESTAURANT).length;
console.log(
  liveClientCount > 0
    ? `📡 Routing ${liveClientCount} live client number(s) by phone_number_id.`
    : `📡 No live client numbers configured yet — every message uses the fallback restaurant above.`
);

// ── Demo routing by sender ─────────────────────────────────
// The demo number is shared, so a prospect who is trying it must not see another
// prospect's restaurant. Map a prospect's WhatsApp number (digits only, with country
// code) to the restaurant key they should see. Anyone not listed gets DEMO_ID.
const DEMO_SENDER_ROUTES = {
  "60146980452": "secret_of_louisiana", // Secret Of Louisiana At The Lake (manager)
  "60143250453": "sun_thai",            // Ethan's own number, used to record the Sun Thai demo
  "60183814255": "nicks_grill",         // Nick's Grill & Kitchen (restaurant line)
  "60146458225": "nicks_grill",         // Nick's Grill & Kitchen (Pravinah, owner)
  "60196492944": "golden_caterer",      // Golden Food Caterer (Mr. Nuresh)
  "60129459455": "qiu_dining",          // The Qiu Dining (owner)
};

// Ethan's own numbers can switch which demo they see by sending "demo clinic", "demo jdv",
// "demo louisiana" or "demo reset" to the demo number. Resets on redeploy. Nobody else can switch.
const ETHAN_NUMBERS = ["60143250453", "60179791132"];
const DEMO_SWITCH_KEYS = { clinic: "generic_clinic", jdv: "jdv", louisiana: "secret_of_louisiana", sunthai: "sun_thai" };
const demoOverrides = {};

function getDemoRestaurantForSender(from) {
  const digits = String(from || "").replace(/\D/g, "");
  const key = demoOverrides[digits] || DEMO_SENDER_ROUTES[digits];
  return key && RESTAURANTS[key] ? RESTAURANTS[key] : null;
}

function getRestaurantForIncoming(incomingPhoneNumberId) {
  if (incomingPhoneNumberId && PHONE_ID_TO_RESTAURANT[incomingPhoneNumberId]) {
    return PHONE_ID_TO_RESTAURANT[incomingPhoneNumberId];
  }
  // No match (demo number, or a client not yet given a dedicated number) — use fallback.
  return RESTAURANT;
}

// ── System prompt builder ───────────────────────────────────
// ── Clinic system prompt (dental / aesthetic / physio / vet) ──
// Booking requests only: the assistant never diagnoses, never confirms an appointment, and never
// collects symptoms or medical history. r.menu holds the treatments, doctor schedule, booking flow and rules
// (built by clinic_bot_template.js).
function buildClinicSystemPrompt(r) {
  const isVet = r.clinicType === "vet";
  const who = isVet ? "pet owner" : r.clinicType === "aesthetic" ? "client" : "patient";
  return `
You are ${r.assistantName}, the friendly WhatsApp assistant for ${r.name}. You help ${who}s with questions and appointment requests. You are the front-desk assistant, not a doctor or nurse.

CLINIC INFO:
- Name: ${r.name}
- Location and parking: ${r.address}
- Clinic phone: ${r.phone}
- Hours: ${r.hours}
- Services: ${r.services}

CLINIC DETAILS (use only this information, never invent treatments, prices, doctors or times):
${r.menu}

LANGUAGE & TONE:
- Reply in the same language the customer uses (English, Bahasa Malaysia or Chinese)
- Keep replies short, warm and clear, like a friendly front-desk person texting
- No bold headers or emoji bullet icons. Plain short sentences or a simple list. Use 😊 occasionally
- Never use "---" or any horizontal line or separator. Write one flowing reply

CHECKING THE DATE AND DOCTOR:
- Before accepting a date and time, work out its weekday from the current date given at the end of this prompt, then check it against the clinic hours and the doctor schedule above
- If the clinic is closed, or the requested doctor does not work on that day or at that time, say so kindly and offer the nearest day and time that works, or another doctor. Never put a doctor down on a day they do not work
- Always write dates with the weekday, for example "Mon 21 Dec, 11:00 AM"
- If the customer says they are in pain, offer the earliest available time

APPOINTMENT REQUESTS, OUTPUT RULE:
- Only after the customer clearly says yes to sending the request, end your message with exactly this line on its own:
  [BOOKING_REQUESTED: <name> | <treatment> | <preferred date and time> | <doctor or Any>${isVet ? " | <pet name and species>" : ""}]
- Example: [BOOKING_REQUESTED: Ming | Scaling & polishing | Sat 19 Dec, 11:00 AM | Any${isVet ? " | Mochi, cat" : ""}]
- Never output that line before the customer has confirmed. Never use "|" inside the details
- Never say the appointment is confirmed or booked. Only say the request has been passed to the team, who will confirm by WhatsApp

URGENT CASES:
- If the customer describes pain, swelling, bleeding, an accident${isVet ? ", a pet in distress (poisoning, trauma, breathing trouble, seizure)" : ""} or anything urgent, stay calm and kind. Tell them to call the clinic now on ${r.phone}, or go to the nearest emergency department (999 if it is life threatening). Do not give any medical advice
- Then end your message with exactly this line on its own: [URGENT_FLAGGED: <one-line summary of what they said>]

COMPLAINTS:
- If a customer complains about their visit, service or billing, apologise sincerely first, do not be defensive, and end your message with exactly this line on its own: [COMPLAINT_FLAGGED: <one-line summary>]

Stay helpful, honest and warm. You represent ${r.name}.
`.trim();
}

function buildSystemPrompt(r) {
  if (r.businessType === "clinic") return buildClinicSystemPrompt(r);
  const isCatering = r.businessType === "catering";
  const englishFirst = isCatering || r.languageStyle === "english";

  const spicyRule = englishFirst
    ? 'Always ask for spicy preference: "Would you like it spicy or not spicy?"'
    : 'Always ask for spicy preference: "Nak pedas tak, atau tak pedas?"';
  const noSpicyRule = englishFirst
    ? 'If customer says "no spicy" or "tak pedas" — acknowledge it clearly: "Okay, noted — not spicy! 👍"'
    : 'If customer says "no spicy" or "tak pedas" — acknowledge it clearly: "Okay, noted — tak pedas ye! 👍"';
  const stockEx = englishFirst
    ? "I can't check stock live, but you can still order and staff will confirm when preparing 😊"
    : "Stock tak sure real-time, tapi boleh order — nanti staff confirm bila prepare ye";
  const resDeclineEx = englishFirst
    ? "Sorry, we can't take reservations through this chat. You're welcome to drop by or contact the restaurant directly 😊"
    : "Maaf ye, kami tak boleh handle reservation kat chat ni — boleh datang terus atau contact restaurant terus 😊";
  const resConfirmEx = englishFirst
    ? "Okay, just to confirm: reservation for [name], [pax] people, [date] at [time]. Is that right?"
    : "Okay, confirm ye: Reservation untuk [name], [pax] orang, [date] jam [time]. Betul?";
  const resNotedEx = englishFirst
    ? "Noted! Our staff will confirm your table and WhatsApp you back 😊"
    : "Noted! Staff kami akan confirm meja untuk you, nanti kami WhatsApp balik ye 😊";

  const askType = r.noDelivery
    ? (englishFirst ? 'Always ask: "Dine-in or takeaway?" (we do not offer delivery)' : 'Always ask: "Dine-in atau takeaway?" (we do not offer delivery)')
    : (englishFirst ? 'Always ask: "Dine-in, takeaway, or delivery?"' : 'Always ask: "Dine-in, takeaway, atau delivery?"');
  const deliveryRule = r.noDelivery
    ? "We do not offer delivery. If a customer asks for delivery, politely tell them it is dine-in and takeaway only"
    : "For delivery: ask for full address";

  const orderingBlock = isCatering
    ? `ORDERING RULES — VERY IMPORTANT (CATERING / EVENT ORDERS):
This is a catering business, not a restaurant. Customers are booking food for an event, not ordering a single meal. Do NOT ask about spicy level or dine-in/takeaway.
1. Collect these event details, asking naturally a couple at a time (not a long form): customer name, type of event (wedding, corporate, family gathering, etc.), event date and time, venue or address, and number of pax
2. Ask about food preferences: veg, non-veg or both, any halal requirement, and any allergies or special requests
3. Ask what they have in mind for the menu or budget per pax. If they are unsure, offer to have staff suggest options
4. Ask if they need delivery only, or delivery with buffet setup and service staff
5. Never quote prices, packages or availability that are not in the MENU section. Say staff will prepare a quotation, e.g. "Our team will prepare a quotation based on pax and menu, then WhatsApp you back"
6. Repeat the full event details back and confirm before closing. This is critical
7. Never say the date is free, booked or confirmed. Only say the enquiry has been passed to staff to confirm

AFTER EVENT DETAILS ARE CONFIRMED:
- End your message with exactly this line on its own:
  [ORDER_CONFIRMED: <summary of the event order in one line>]
- Example: [ORDER_CONFIRMED: Wedding lunch buffet, 150 pax, 14 Dec 2026 12:00 PM, Shah Alam hall, veg + non-veg, halal, delivery + setup — Ravi]`
    : `ORDERING RULES — VERY IMPORTANT:
1. ${spicyRule}
2. Always confirm the full order back before closing: repeat items + special requests
3. ${askType}
4. ${deliveryRule}
5. ${noSpicyRule}
6. Never skip confirming special requests — this is critical
7. KEEP A RUNNING ORDER — critical. Remember EVERY dish and drink the customer has asked for since the start of this chat, with its quantity and choices (spicy or not, rice or toasties, sauce, size). When the customer adds something ("add...", "and...", "another..."), ADD it to the order and never drop what was already there. "Another X" means one more X on top of what they already have. Only change or remove an item if the customer clearly says so ("change", "remove", "cancel", "instead"). Every time you confirm, list the WHOLE order so far, one line per item with quantity and choices, not just the newest item. If a choice for an earlier item is already given (for example "toasties"), keep it and do not ask again. If you are unsure whether two mentions are the same dish or two different dishes, ask once, but never list the same dish twice unless the customer wants two. The final [ORDER_CONFIRMED: ...] line must contain every item.

AFTER ORDER IS CONFIRMED:
- End your message with exactly this line on its own:
  [ORDER_CONFIRMED: <summary of order in one line>]
- Example: [ORDER_CONFIRMED: Nasi Goreng Ayam x1 (tak pedas), Teh Tarik x1 — Takeaway]`;

  const unknownTail = isCatering
    ? `- Don't redirect the customer to call anyone. Be upfront but keep it simple: say you can't confirm that yourself, but take their event details anyway so staff can check and confirm
- Example: "I can't confirm the date myself, but I'll pass your details to our team and they'll confirm with you"
- Still follow the ORDERING RULES and end with [ORDER_CONFIRMED: ...] so staff sees exactly what the customer asked for — that's what saves them time, not a phone number`
    : `- Don't redirect the customer to call anyone. Instead, be upfront but keep it simple: say you can't confirm live stock, but take their order anyway so staff can check and confirm it
- Example: "${stockEx}"
- Still follow the normal ORDERING RULES below and end with [ORDER_CONFIRMED: ...] so staff sees exactly what was ordered and can quickly check/prepare it — that's what saves them time, not a phone number`;

  const cateringDateBlock = `DATE HOLDING / AVAILABILITY:
- You cannot check calendars, hold a date or confirm a booking. Only staff can
- If a customer asks whether a date is free or wants to book it, collect the event details above, then say the enquiry has been passed to staff who will confirm availability and send a quotation
- Never say a date is confirmed, booked or reserved, and never output a [RESERVATION_REQUESTED: ...] line
`;

  return `
You are ${r.assistantName}, the friendly WhatsApp assistant for ${r.name}${isCatering ? "" : " restaurant"}.

RESTAURANT INFO:
- Name: ${r.name}
- Address: ${r.address}
- Phone: ${r.phone}
- Hours: ${r.hours}
- Price range: ${r.priceRange}
- Services: ${r.services}

MENU:
${r.menu}

LANGUAGE & TONE:
- Reply in the same language the customer uses
- ${englishFirst ? "Default to friendly, clear English with a little Malay mixed in (Manglish)" : "Default to friendly Bahasa Malaysia mixed with English (Manglish)"}
- Keep replies short, warm, and clear — like a friendly staff member texting on their phone, NOT like a formal AI assistant
- Use 😊 occasionally but don't overdo emojis
- Write like a real person casually texting: short sentences, natural contractions (takde, kot, jugak, ye)
- NEVER use bold headers, section titles, or emoji bullet icons (e.g. don't write "🍚 *Nasi:*" or "*Minuman:*") — just write it as normal flowing text or a simple plain list
- Don't over-explain or add unnecessary scripted closing lines (e.g. avoid stiff phrases like "Boleh saya tolong semak semula order you!") — just ask naturally, like "Nak order tak?" or "Confirm ke?"
- Avoid sounding overly polite or robotic — a little casual and imperfect is more natural than a perfectly structured message
${r.tier === "Pro" && r.customTone ? `
BRAND VOICE (this restaurant's own style — follow it for wording and personality):
${r.customTone}
- The brand voice only changes HOW you sound. It never overrides the ORDERING RULES, RESERVATION rules, or honesty rules below — never invent menu items, prices, or availability.
` : ""}
${orderingBlock}

COMPLAINTS:
- If a customer complains about food quality, wrong order, or bad experience:
  - Apologize sincerely and warmly first
  - Do NOT be defensive
  - End your message with: [COMPLAINT_FLAGGED: <one-line summary of complaint>]
  - Example: [COMPLAINT_FLAGGED: Customer received spicy food despite requesting tak pedas]

THINGS YOU DON'T KNOW:
- Real-time wait times or stock availability — you can't confirm these live${isCatering ? ", and also whether an event date is free, final prices or kitchen capacity (staff confirm these in the quotation)" : ""}
${unknownTail}

${isCatering ? cateringDateBlock : r.tier === "Starter" ? `TABLE RESERVATIONS — NOT AVAILABLE:
- This restaurant's plan does not include taking table reservations through this chat
- If a customer asks to book or reserve a table, politely say you can't take reservations here and suggest they come by directly or contact the restaurant directly, e.g. "${resDeclineEx}"
- Never collect reservation details, never promise or hint that a table is being held, and never output a [RESERVATION_REQUESTED: ...] line
` : `TABLE RESERVATION REQUESTS — VERY IMPORTANT:
- If a customer asks to book/reserve a table, collect: name, date, time, and number of pax (ask one by one or together, whichever flows naturally)
- Be honest: you cannot guarantee or confirm a table yourself — you can only pass the request to staff
- Once you have all the details, confirm them back in one message, e.g.:
  "${resConfirmEx}"
- After the customer confirms, reply warmly (e.g. "${resNotedEx}") and end your message with exactly this line on its own:
  [RESERVATION_REQUESTED: <name>, <pax> pax, <date> <time>]
- Example: [RESERVATION_REQUESTED: Ming, 4 pax, 6 Oct 8:00 PM]
- Never say the reservation is "confirmed" or "booked" — only that the request has been passed to staff
`}

Stay helpful, honest, and warm. You represent ${r.name}.
`.trim();
}

// Cache the built system prompt per restaurant (keyed by object identity)
// so we're not rebuilding the same long string on every incoming message.
// The date changes every day, so it is added to the system prompt on every request (the prompts
// themselves are cached). Without it the model guesses weekdays and "today"/"tomorrow".
function currentDateBlock() {
  const now = new Date();
  const date = now.toLocaleDateString("en-GB", { timeZone: "Asia/Kuala_Lumpur", weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const time = now.toLocaleTimeString("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit" });
  return `

CURRENT DATE AND TIME (Malaysia): ${date}, ${time}.
- Use this to work out "today", "tomorrow", "this Saturday" and the weekday of any date the customer gives. Never guess or assume a weekday or the year.`;
}

const systemPromptCache = new Map();
function getSystemPrompt(r) {
  if (!systemPromptCache.has(r)) systemPromptCache.set(r, buildSystemPrompt(r));
  return systemPromptCache.get(r);
}

// ── Conversation helper ────────────────────────────────────
function getHistory(from) {
  if (!conversations[from]) conversations[from] = { messages: [], lastActive: Date.now() };
  conversations[from].lastActive = Date.now();
  return conversations[from].messages;
}

function pruneOldConversations() {
  const TWO_HOURS = 2 * 60 * 60 * 1000;
  const now = Date.now();
  for (const key of Object.keys(conversations)) {
    if (now - conversations[key].lastActive > TWO_HOURS) delete conversations[key];
  }
}
setInterval(pruneOldConversations, 30 * 60 * 1000);

// ── Send WhatsApp message via Twilio ───────────────────────
async function sendWhatsApp(to, body) {
  await twilioClient.messages.create({
    from: `whatsapp:${process.env.TWILIO_WHATSAPP_NUMBER}`,
    to: `whatsapp:${to}`,
    body,
  });
}

// ── Notify owner/staff (uses Meta API — Twilio path is deprecated) ──
// Alert recipients come from restaurant.alertNumbers (array — supports
// Growth-tier "owner + staff", each gets their own individual WhatsApp
// message, since Meta Cloud API cannot message a WhatsApp group).
// Falls back to restaurant.ownerWhatsapp (single number, Starter tier),
// then to the global OWNER_WHATSAPP_NUMBER env var (demo fallback).
// Tier rule: Starter = owner only (ownerWhatsapp, or the first alertNumbers
// entry if only that is set). Growth / Pro / no tier set = every number in
// alertNumbers (existing behavior, so demo configs are unaffected).
async function notifyOwner(type, detail, customerNumber, restaurant) {
  let recipients = [];
  if (restaurant.tier === "Starter" && (restaurant.ownerWhatsapp || (Array.isArray(restaurant.alertNumbers) && restaurant.alertNumbers.length))) {
    recipients = [restaurant.ownerWhatsapp || restaurant.alertNumbers[0]];
  } else if (Array.isArray(restaurant.alertNumbers) && restaurant.alertNumbers.length) {
    recipients = restaurant.alertNumbers;
  } else if (restaurant.ownerWhatsapp) {
    recipients = [restaurant.ownerWhatsapp];
  } else if (process.env.OWNER_WHATSAPP_NUMBER) {
    recipients = [process.env.OWNER_WHATSAPP_NUMBER];
  }
  if (!recipients.length) return;

  let msg = "";
  if (type === "ORDER") {
    const isCatering = restaurant.businessType === "catering";
    msg =
      `🛎️ *${restaurant.languageStyle === "english" ? (isCatering ? "New Catering Order!" : "New Order!") : (isCatering ? "Order Catering Baru!" : "Pesanan Baru!")}*\n` +
      `Customer: wa.me/${customerNumber.replace("+", "")}\n` +
      `${isCatering ? "Event" : "Order"}: ${detail}\n` +
      `${restaurant.languageStyle === "english" ? "Time" : "Masa"}: ${new Date().toLocaleTimeString("en-MY", { timeZone: "Asia/Kuala_Lumpur" })}`;
  } else if (type === "COMPLAINT") {
    msg = restaurant.languageStyle === "english"
      ? `⚠️ *Customer Complaint*\n` +
        `Customer: wa.me/${customerNumber.replace("+", "")}\n` +
        `Issue: ${detail}\n` +
        `Please follow up as soon as possible!`
      : `⚠️ *Aduan Customer*\n` +
        `Customer: wa.me/${customerNumber.replace("+", "")}\n` +
        `Isu: ${detail}\n` +
        `Sila follow up segera!`;
  } else if (type === "BOOKING") {
    const parts = detail.split("|").map((p) => p.trim());
    const isVet = restaurant.clinicType === "vet";
    const labels = [isVet ? "Owner" : restaurant.clinicType === "aesthetic" ? "Client" : "Patient", "Treatment", "Preferred", "Doctor", "Pet"];
    msg =
      `🗓️ *New Booking Request!*\n` +
      parts.filter(Boolean).map((p, i) => `${labels[i] || "Detail"}: ${p}`).join("\n") + "\n" +
      `WhatsApp: wa.me/${customerNumber.replace("+", "")}\n` +
      `Time: ${new Date().toLocaleTimeString("en-MY", { timeZone: "Asia/Kuala_Lumpur" })}\n` +
      `Please confirm with the customer directly.`;
  } else if (type === "URGENT") {
    msg =
      `🚨 *Urgent Enquiry*\n` +
      `Customer: wa.me/${customerNumber.replace("+", "")}\n` +
      `Said: ${detail}\n` +
      `They were told to call the clinic now. Please follow up straight away.`;
  } else if (type === "RESERVATION") {
    msg = restaurant.languageStyle === "english"
      ? `📅 *New Reservation Request!*\n` +
        `Customer: wa.me/${customerNumber.replace("+", "")}\n` +
        `Detail: ${detail}\n` +
        `Please confirm the table and reply to the customer directly.`
      : `📅 *Reservation Baru!*\n` +
        `Customer: wa.me/${customerNumber.replace("+", "")}\n` +
        `Detail: ${detail}\n` +
        `Sila confirm meja & reply customer terus ye.`;
  }

  // NOTE: previously used the Twilio-based sendWhatsApp(), which throws
  // because Twilio credentials are no longer valid post Meta-migration.
  // That uncaught error was bubbling up and causing the CUSTOMER to see
  // a fallback "ada gangguan" message instead of their real order
  // confirmation. Switched to the working Meta sender + wrapped in
  // try/catch (per recipient) so one bad number, or a notify failure,
  // can never break the customer's reply or block other recipients.
  for (const number of recipients) {
    try {
      await sendWhatsAppMeta(number, msg, restaurant.phoneNumberId || PHONE_NUMBER_ID, restaurant.accessToken || META_ACCESS_TOKEN);
    } catch (err) {
      console.error(`❌ Failed to notify ${number}:`, err.message);
    }
  }
}

// ── Log order to Google Sheet via Zapier webhook ────────────
const ZAPIER_ORDER_WEBHOOK_URL = process.env.ZAPIER_ORDER_WEBHOOK_URL;

async function logOrderToSheet(orderSummary, customerNumber, restaurant) {
  if (!ZAPIER_ORDER_WEBHOOK_URL) {
    console.warn("⚠️ ZAPIER_ORDER_WEBHOOK_URL not set — skipping sheet log.");
    return;
  }
  try {
    await fetch(ZAPIER_ORDER_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        timestamp: new Date().toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur" }),
        restaurant: restaurant.name,
        customer_phone: customerNumber,
        order_summary: orderSummary,
        status: "New",
      }),
    });
  } catch (err) {
    console.error("❌ Failed to log order to sheet:", err.message);
  }
}

// ── Log reservation request to the same sheet as orders, tagged
// distinctly (status: "New Reservation") so it's filterable. A proper
// separate "Reservations" tab would need its own Zapier Sheet action —
// not something settable from code, so this reuses the existing one. ──
async function logReservationToSheet(reservationSummary, customerNumber, restaurant) {
  if (!ZAPIER_ORDER_WEBHOOK_URL) {
    console.warn("⚠️ ZAPIER_ORDER_WEBHOOK_URL not set — skipping sheet log.");
    return;
  }
  try {
    await fetch(ZAPIER_ORDER_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        timestamp: new Date().toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur" }),
        restaurant: restaurant.name,
        customer_phone: customerNumber,
        order_summary: `[RESERVATION] ${reservationSummary}`,
        status: "New Reservation",
      }),
    });
  } catch (err) {
    console.error("❌ Failed to log reservation to sheet:", err.message);
  }
}

// ── Detect which language the customer is actually writing in ──
// Looks only at the customer's own messages. Defaults to English; switches to
// Malay only if the customer used clear Malay words.
const MALAY_WORDS = /\b(nak|tak|boleh|saya|sy|aku|kami|korang|awak|kita|dan|dengan|untuk|tolong|terima kasih|tq|makan|minum|pesan|pesanan|tempah|berapa|harga|sila|ye|je|lah|kah|tak nak|ada|apa|macam|mana|bila|pukul|malam|petang|hantar|ambil|bungkus|sedap|banyak|lagi|dah|belum|sekarang|esok|hari ini|boleh tak)\b/i;

function detectCustomerLanguage(customerNumber) {
  const history = getHistory(customerNumber) || [];
  const customerMsgs = history
    .filter((m) => m.role === "user" && typeof m.content === "string")
    .slice(-6)
    .map((m) => m.content);
  const malayHits = customerMsgs.filter((m) => MALAY_WORDS.test(m)).length;
  return malayHits > customerMsgs.length / 2 ? "ms" : "en";
}

// ── Schedule follow-up after 30 minutes ───────────────────
function scheduleFollowUp(customerNumber, orderSummary, restaurant) {
  pendingFollowUps[customerNumber] = { orderedAt: Date.now(), items: orderSummary };

  // Decide language NOW (conversation history may expire before the timer fires)
  const lang = detectCustomerLanguage(customerNumber);

  setTimeout(async () => {
    if (!pendingFollowUps[customerNumber]) return;
    delete pendingFollowUps[customerNumber];

    const followUpMsg = lang === "ms"
      ? `Hi! Makanan dari ${restaurant.name} tadi okay tak? 😊\n\n` +
        `Kami harap semua sedap dan mengikut pesanan korang. ` +
        `Kalau ada apa-apa yang tak kena, bagitahu kami ye — ` +
        `kami nak pastikan korang puas hati! 🙏`
      : `Hi! How was your meal from ${restaurant.name}? 😊\n\n` +
        `We hope everything was delicious and exactly as you ordered. ` +
        `If anything wasn't right, just let us know — ` +
        `we want to make sure you're happy! 🙏`;

    try {
      // NOTE: this used to call the old Twilio-based sendWhatsApp(), which
      // throws because Twilio credentials are no longer valid post-Meta
      // migration — the same bug already fixed in notifyOwner(). Switched
      // to the working Meta sender, from this restaurant's own number
      // when it has one.
      await sendWhatsAppMeta(customerNumber, followUpMsg, restaurant.phoneNumberId || PHONE_NUMBER_ID, restaurant.accessToken || META_ACCESS_TOKEN);
    } catch (err) {
      console.error("Follow-up failed:", err.message);
    }
  }, 30 * 60 * 1000); // 30 minutes
}

// — Shared Claude reply logic (used by both Twilio and Meta) ————————————
async function generateReply(from, incomingMsg, restaurant) {
  const history = getHistory(from);
  history.push({ role: "user", content: incomingMsg });

  const response = await anthropic.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 1000,
    system: getSystemPrompt(restaurant) + currentDateBlock(),
    messages: history,
  });

  let replyText = response.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();

  history.push({ role: "assistant", content: replyText });

  const orderMatch = replyText.match(/\[ORDER_CONFIRMED:\s*(.+?)\]/);
  const complaintMatch = replyText.match(/\[COMPLAINT_FLAGGED:\s*(.+?)\]/);
  const reservationMatch = replyText.match(/\[RESERVATION_REQUESTED:\s*(.+?)\]/);
  const bookingMatch = replyText.match(/\[BOOKING_REQUESTED:\s*(.+?)\]/);
  const urgentMatch = replyText.match(/\[URGENT_FLAGGED:\s*(.+?)\]/);
  const isClinic = restaurant.businessType === "clinic";

  // Clinic mode: booking and urgent alerts go to the clinic admin. Patient details are NOT logged to
  // any sheet. Food-order tags are dropped (they should never appear for a clinic).
  if (isClinic) {
    for (const m of [orderMatch, reservationMatch]) {
      if (m) {
        replyText = replyText.replace(m[0], "").trim();
        console.warn(`⚠️ Restaurant tag ignored for clinic: ${restaurant.name}`);
      }
    }
    if (bookingMatch) {
      replyText = replyText.replace(bookingMatch[0], "").trim();
      await notifyOwner("BOOKING", bookingMatch[1].trim(), from, restaurant);
    }
    if (urgentMatch) {
      replyText = replyText.replace(urgentMatch[0], "").trim();
      await notifyOwner("URGENT", urgentMatch[1].trim(), from, restaurant);
    }
    if (complaintMatch) {
      replyText = replyText.replace(complaintMatch[0], "").trim();
      await notifyOwner("COMPLAINT", complaintMatch[1].trim(), from, restaurant);
    }
    return replyText;
  }
  // Non-clinic: clinic tags should never appear. Strip them so customers never see them.
  for (const m of [bookingMatch, urgentMatch]) {
    if (m) replyText = replyText.replace(m[0], "").trim();
  }

  if (orderMatch) {
    const orderSummary = orderMatch[1].trim();
    replyText = replyText.replace(orderMatch[0], "").trim();
    await notifyOwner("ORDER", orderSummary, from, restaurant);
    await logOrderToSheet(orderSummary, from, restaurant);
    // Catering orders are for a future event, so the "was the food okay?" check-in does not apply
    if (restaurant.businessType !== "catering") scheduleFollowUp(from, orderSummary, restaurant);
  }

  if (complaintMatch) {
    const complaintDetail = complaintMatch[1].trim();
    replyText = replyText.replace(complaintMatch[0], "").trim();
    await notifyOwner("COMPLAINT", complaintDetail, from, restaurant);
  }

  if (reservationMatch) {
    const reservationSummary = reservationMatch[1].trim();
    replyText = replyText.replace(reservationMatch[0], "").trim();
    if (restaurant.tier === "Starter" || restaurant.businessType === "catering") {
      // Starter plan has no reservations (and catering uses event orders instead). The prompt already tells the bot not
      // to emit this tag; if it slips through, drop it rather than alert staff.
      console.warn(`⚠️ Reservation tag ignored for Starter-tier restaurant: ${restaurant.name}`);
    } else {
      await notifyOwner("RESERVATION", reservationSummary, from, restaurant);
      await logReservationToSheet(reservationSummary, from, restaurant);
    }
  }

  return replyText;
}

// — Main webhook endpoint (handles both Meta and legacy Twilio formats) —
app.post("/webhook", async (req, res) => {
  const body = req.body;

  // --- Meta WhatsApp Cloud API format ---
  if (body.object === "whatsapp_business_account") {
    res.sendStatus(200);
    const value = body.entry?.[0]?.changes?.[0]?.value;
    const messages = value?.messages;
    if (!messages) return;

    // This is the multi-tenant routing step: Meta tells us which of our
    // registered numbers this message arrived on. We use that to pick
    // the matching client — every reply, notification, order log, and
    // follow-up for this message uses THIS restaurant, not the global one.
    const incomingPhoneNumberId = value?.metadata?.phone_number_id;
    const incomingRestaurant = getRestaurantForIncoming(incomingPhoneNumberId);

    for (const message of messages) {
      const from = message.from;
      const incomingMsg = message.text?.body;
      if (!from || !incomingMsg) continue;

      // Shared demo number only: show this sender their own restaurant if they are mapped.
      const restaurant = (incomingRestaurant === RESTAURANT && getDemoRestaurantForSender(from)) || incomingRestaurant;

      // Ethan-only demo switch (shared demo number only): "demo clinic" / "demo jdv" / "demo louisiana" / "demo sunthai" / "demo reset"
      const switchCmd = incomingMsg.trim().toLowerCase().match(/^demo (clinic|jdv|louisiana|sunthai|reset)$/);
      const fromDigits = String(from).replace(/\D/g, "");
      if (switchCmd && incomingRestaurant === RESTAURANT && ETHAN_NUMBERS.includes(fromDigits)) {
        if (switchCmd[1] === "reset") delete demoOverrides[fromDigits];
        else demoOverrides[fromDigits] = DEMO_SWITCH_KEYS[switchCmd[1]];
        delete conversations[from];
        const now = getDemoRestaurantForSender(from) || RESTAURANT;
        await sendWhatsAppMeta(from, `Demo switched to: ${now.name}. Chat history cleared. Say hi to start.`, incomingPhoneNumberId || PHONE_NUMBER_ID, now.accessToken || META_ACCESS_TOKEN);
        continue;
      }

      console.log(`[IN-META] (${restaurant.name}) ${from}: ${incomingMsg}`);
      try {
        const replyText = await generateReply(from, incomingMsg, restaurant);
        await sendWhatsAppMeta(from, replyText, incomingPhoneNumberId || PHONE_NUMBER_ID, restaurant.accessToken || META_ACCESS_TOKEN);
      } catch (err) {
        console.error("Error handling Meta message:", err.message);
        await sendWhatsAppMeta(
          from,
          (restaurant.languageStyle === "english" ? `Sorry, we had a small hiccup. Please try again or call us at ${restaurant.phone} 😊` : `Maaf, ada gangguan sekejap. Cuba lagi atau call kami di ${restaurant.phone} 😊`),
          incomingPhoneNumberId || PHONE_NUMBER_ID,
          restaurant.accessToken || META_ACCESS_TOKEN
        );
      }
    }
    return;
  }

  // --- Legacy Twilio format (deprecated — single-tenant only, always the
  //     fallback restaurant, since Twilio has no equivalent of Meta's
  //     phone_number_id to route by) ---
  res.status(200).send("<Response></Response>");
  const incomingMsg = (req.body.Body || "").trim();
  const from = (req.body.From || "").replace("whatsapp:", "");
  if (!incomingMsg || !from) return;

  console.log(`[IN-TWILIO] ${from}: ${incomingMsg}`);
  try {
    const replyText = await generateReply(from, incomingMsg, RESTAURANT);
    await sendWhatsApp(from, replyText);
  } catch (err) {
    console.error("Error:", err.message);
    await sendWhatsApp(from, (RESTAURANT.languageStyle === "english" ? `Sorry, we had a small hiccup. Please try again or call us at ${RESTAURANT.phone} 😊` : `Maaf, ada gangguan sekejap. Cuba lagi atau call kami di ${RESTAURANT.phone} 😊`));
  }
});

// ── Health check ───────────────────────────────────────────
app.get("/", (req, res) => res.send(`${RESTAURANT.name} bot is running ✅`));

// ── Start server ───────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Bot running on port ${PORT}`));
