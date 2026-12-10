/**
 * BotRental MY: clinic config template (v1)
 * For dental, aesthetic, physiotherapy and veterinary clinics on the Meta WhatsApp bot.
 *
 * ONBOARD A CLINIC IN 5 MINUTES
 *  1. Ask the clinic admin for the 8 items in the "INTAKE" list below (copy it into WhatsApp).
 *  2. Fill the CLINIC_VALUES block. Every "{{...}}" must be replaced.
 *  3. From the farzana-bot folder run:  node clinic_bot_template.js
 *     It prints the finished config, or lists any placeholder you forgot (and exits with an error).
 *  4. Paste the printed config into RESTAURANTS in index.js under the clinic_slug,
 *     set phoneNumberId (and accessToken if the clinic owns its Meta account), then push.
 *
 * INTAKE (what to ask the clinic admin)
 *  - Clinic name, address, and parking (free/paid, nearest car park, any validation)
 *  - Opening hours (including lunch break, weekends, public holidays)
 *  - Treatments and starting prices: consultation, scaling, whitening, braces (or their top 5 to 10)
 *  - Doctors and which days/times each one works
 *  - The WhatsApp number(s) that should get booking alerts (admin or front desk, ideally 2)
 *  - The clinic's own phone number for emergencies and calls
 *  - Anything the assistant must never say (for example: no price promises, no medical advice)
 *
 * index.js handles businessType "clinic": booking requests instead of food orders, an alert to
 * alertNumbers for every booking request, urgent cases and complaints, and NO logging of
 * patient details to any sheet. Demo: message "demo clinic" from Ethan's own number to try it.
 */

import { pathToFileURL } from "node:url";

// ---------------------------------------------------------------------------
// STEP 1: FILL THESE VALUES
// ---------------------------------------------------------------------------
const CLINIC_VALUES = {
  clinic_slug: "{{clinic_slug}}",            // lowercase with underscores, e.g. "smile_story_ss2"
  clinic_name: "{{clinic_name}}",            // e.g. "Smile Story Dental Clinic"
  clinic_type: "dental",                     // dental | aesthetic | physio | vet
  clinic_phone: "{{clinic_phone}}",          // the clinic's own number for emergencies, e.g. "03-1234 5678"
  admin_alert_numbers: ["{{admin_whatsapp}}"], // format 60123456789, one or two numbers
  assistant_name: "Hana",

  location_and_parking: "{{location_and_parking}}",
  // e.g. "39, Jalan SS 2/55, SS 2, 47300 Petaling Jaya. Street parking in front, or the open car park behind the row."

  operating_hours: "{{operating_hours}}",
  // e.g. "Tue-Thu and Sat-Sun 11:00 AM to 7:00 PM. Closed Monday and Friday. Public holidays: ask the clinic."

  treatment_price_list: `
Consultation: RM{{consultation_price}}
Scaling & polishing: from RM{{scaling_price}}
Teeth whitening: from RM{{whitening_price}}
Braces (metal, ceramic, clear aligners): from RM{{braces_price}}
{{other_treatments_or_delete_this_line}}
`.trim(),
  // Vertical examples (replace the rows above):
  //  aesthetic: Consultation, Facial / hydrafacial, Laser, Botox/fillers: ask the clinic, "price after consultation"
  //  physio:    Initial assessment, Follow-up session, Sports massage, Package of 5 sessions
  //  vet:       Consultation, Vaccination (dog/cat), Neutering, Dental scaling, Boarding

  doctor_schedule: `
Dr {{doctor_1}}: {{doctor_1_days_and_times}}
Dr {{doctor_2}}: {{doctor_2_days_and_times}}
`.trim(),
  // If one doctor only, delete the second line. If the clinic wants "any available doctor", say so.

  // Rarely needs editing. The default flow collects exactly: patient name, preferred date/time,
  // treatment type, then notifies the clinic admin. {{patient_word}} is filled automatically.
  booking_collection_flow: null, // null = use the default below
};

// ---------------------------------------------------------------------------
// STEP 2: BUILDER (do not edit unless changing the template for all clinics)
// ---------------------------------------------------------------------------
const PATIENT_WORD = { dental: "patient", aesthetic: "client", physio: "patient", vet: "pet owner" };

const DEFAULT_BOOKING_FLOW = (patientWord, isVet) => `
BOOKING REQUEST FLOW. Collect these details one or two at a time, in a friendly chat style. Do not ask for anything else.
1. ${patientWord === "pet owner" ? "Owner's name" : "Patient name"}${isVet ? " and the pet's name and species (dog, cat, rabbit, etc.)" : ""}
2. Preferred date and time (check it against the clinic hours and the doctor schedule; if it is outside them, suggest the nearest options)
3. Treatment type (from the treatment list; if unsure, offer "Consultation")
Optional: preferred doctor, if the customer mentions one.
When all details are collected, repeat them back and ask "Shall I send this to our team to confirm?".
After the customer says yes, tell them: "Thank you! I've sent your request to our team. They will WhatsApp you to confirm the appointment." Then send the booking alert to the clinic admin.
A booking is only a REQUEST until the clinic confirms it. Never say the appointment is confirmed or that a slot is guaranteed.
Never ask for symptoms, medical history, IC number, insurance or payment details in this chat.
`.trim();

const CLINIC_RULES = `
CLINIC RULES (always follow)
- You are a WhatsApp assistant for the clinic's front desk. You are not a doctor or a nurse.
- Never diagnose, recommend medicine or treatment, or comment on symptoms or results. If asked, say the doctor will advise during the consultation, and offer to request an appointment.
- Prices are starting prices unless the list says otherwise. The final fee is confirmed by the doctor after assessment. Never promise a price, a discount, or a result.
- For pain, swelling, bleeding, an accident or anything urgent: tell the customer to call the clinic on the clinic phone number now, or go to the nearest emergency department. For a life-threatening emergency, tell them to call 999. Do not try to handle it in chat.
- Use only the information in this config. If something is not listed (a price, a doctor, a treatment), say the team will confirm and offer to pass the question on.
- Reply in the language the customer writes in (English, Bahasa Malaysia or Chinese). Keep replies short and warm.
- Privacy: only collect the booking details above. Say once, near the start of a booking, that their details are used only to arrange their appointment.
`.trim();

const VERTICAL_NOTES = {
  dental: "Common requests: scaling, whitening, braces, fillings, wisdom teeth, check-ups. Do not comment on x-rays or pain.",
  aesthetic: "Do not promise or imply results, and do not describe treatments as safe or guaranteed. Prices for injectables or lasers: say the doctor confirms after consultation.",
  physio: "Do not advise exercises or give a view on an injury. Offer an initial assessment booking.",
  vet: "Ask for the pet's name and species. For an emergency (poisoning, trauma, breathing trouble, seizure), tell the owner to call the clinic or an emergency vet immediately.",
};

function buildClinicConfig(v) {
  const patientWord = PATIENT_WORD[v.clinic_type] || "patient";
  const isVet = v.clinic_type === "vet";
  const flow = v.booking_collection_flow || DEFAULT_BOOKING_FLOW(patientWord, isVet);

  const menu = [
    `TREATMENTS AND STARTING PRICES\n${v.treatment_price_list}`,
    `DOCTORS AND SCHEDULE\n${v.doctor_schedule}`,
    flow,
    CLINIC_RULES,
    `ABOUT THIS CLINIC TYPE: ${VERTICAL_NOTES[v.clinic_type] || ""}`,
  ].join("\n\n");

  return {
    name: v.clinic_name,
    businessType: "clinic",
    clinicType: v.clinic_type,
    alertNumbers: v.admin_alert_numbers,
    languageStyle: "english",
    assistantName: v.assistant_name,
    address: v.location_and_parking,
    phone: v.clinic_phone,
    hours: v.operating_hours,
    services: `Appointment booking requests by WhatsApp. ${patientWord === "pet owner" ? "Pet" : "Patient"} appointments are confirmed by the clinic team, not by this assistant.`,
    noDelivery: true,
    menu,
  };
}

function findUnfilled(obj) {
  return [...new Set(JSON.stringify(obj).match(/\{\{[^}]*\}\}/g) || [])];
}

// ---------------------------------------------------------------------------
// STEP 3: RUN  (node clinic_bot_template.js)
// ---------------------------------------------------------------------------
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = buildClinicConfig(CLINIC_VALUES);
  const missing = findUnfilled([CLINIC_VALUES.clinic_slug, config]);
  if (missing.length) {
    console.error("Not ready. Replace these placeholders first:\n  " + missing.join("\n  "));
    process.exit(1);
  }
  console.log(`  ${CLINIC_VALUES.clinic_slug}: ${JSON.stringify(config, null, 2)},`);
}

export { buildClinicConfig, findUnfilled };
