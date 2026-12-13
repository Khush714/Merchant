/**
 * Savour Restaurant Partner Agreement content — version 1.0.
 *
 * Structured blocks rendered into a PDF by agreement-pdf.ts. This is the
 * execution draft referenced by the restaurant agreement flow. It is not a
 * substitute for review by an Indian commercial lawyer, GST professional and
 * FSSAI adviser.
 */

export const AGREEMENT_VERSION = "1.0";
export const AGREEMENT_TITLE = "Savour Restaurant Partner Agreement";
export const OPERATING_TERRITORY = "Bharuch, Gujarat (initial)";
export const DOCUMENT_STATUS = "Execution draft — complete all blanks before signing";

type AgBlock =
  | { kind: "title"; text: string }
  | { kind: "subtitle"; text: string }
  | { kind: "notice"; text: string }
  | { kind: "section"; num: string; title: string }
  | { kind: "paragraph"; text: string }
  | { kind: "pagebreak" };

/** Full agreement body as renderable blocks. */
export const AGREEMENT_BLOCKS: AgBlock[] = [
  { kind: "title", text: "SAVOUR • RESTAURANT PARTNER AGREEMENT • VERSION 1.0" },
  { kind: "subtitle", text: "Restaurant Partner Agreement" },
  { kind: "subtitle", text: "Marketplace listing, online ordering, payment collection and fulfilment terms" },
  { kind: "notice", text: "EXECUTION DRAFT — COMPLETE ALL BLANKS BEFORE SIGNING" },
  { kind: "notice", text: "This template is prepared for Savour's proposed India marketplace model. It is not a substitute for review by an Indian commercial lawyer, GST professional and FSSAI adviser. Do not sign in the name of an unincorporated company. Identify the actual contracting person/entity and confirm payment-collection compliance before live transactions." },
  { kind: "notice", text: "Agreement ID ________________________________   Effective date ____ / ____ / ______" },
  { kind: "notice", text: "Operating territory " + OPERATING_TERRITORY + "   Version " + AGREEMENT_VERSION },
  { kind: "pagebreak" },

  { kind: "section", num: "1", title: "PARTIES" },
  { kind: "paragraph", text: "MARKETPLACE OPERATOR                              RESTAURANT PARTNER" },
  { kind: "paragraph", text: "Legal name: ____________________________________               Legal/business name: ____________________________" },
  { kind: "paragraph", text: "Trading name: Savour                             Restaurant brand: _______________________________" },
  { kind: "paragraph", text: "Business address: _______________________________              Restaurant address: _____________________________" },
  { kind: "paragraph", text: "PAN: __________________ GSTIN (if applicable): __________________            PAN: __________________ GSTIN (if applicable): __________________" },
  { kind: "paragraph", text: "Authorised signatory: ___________________________             Owner/authorised signatory: ______________________" },
  { kind: "paragraph", text: "Email: __________________ Mobile: __________________                 Email: __________________ Mobile: __________________" },
  { kind: "paragraph", text: "                                                       FSSAI licence/registration no.: ____________________" },
  { kind: "paragraph", text: "The Marketplace Operator and Restaurant Partner are each a “Party” and together the “Parties”. The person or entity identified as Marketplace Operator above is the contracting party. “Savour” is the trading/platform name and does not, by itself, identify a separate legal entity." },

  { kind: "section", num: "2", title: "PURPOSE AND NATURE OF THE RELATIONSHIP" },
  { kind: "paragraph", text: "This Agreement governs the Restaurant Partner's participation in Savour's digital marketplace, including restaurant discovery, menu display, online ordering, order management, payment collection where lawfully enabled, customer support coordination and settlement reporting." },
  { kind: "paragraph", text: "The Restaurant Partner remains an independent food business operator and is responsible for its premises, kitchen, staff, ingredients, preparation, food safety, packaging, inventory, pricing and fulfilment. Nothing in this Agreement creates an employment relationship, franchise, partnership, joint venture or general agency between the Parties." },
  { kind: "paragraph", text: "The relationship is non-exclusive. The Restaurant Partner may sell through its own channels and other marketplaces. Savour may list other restaurants, including competing businesses." },

  { kind: "section", num: "3", title: "ONBOARDING, VERIFICATION AND RESTAURANT INFORMATION" },
  { kind: "paragraph", text: "The Restaurant Partner shall provide accurate, complete and current information and documents reasonably required for onboarding, including identity and business details, PAN, applicable GST details, FSSAI licence/registration, bank account evidence, restaurant address, menu, prices, photographs and authorised contact details." },
  { kind: "paragraph", text: "The Restaurant Partner authorises Savour to verify submitted information and to request updated documents when reasonably necessary. Submission does not guarantee approval or activation. Savour may defer, reject or suspend onboarding for incomplete or invalid documents, inability to verify the business, suspected fraud, food-safety concerns or legal/regulatory risk." },
  { kind: "paragraph", text: "The Restaurant Partner shall promptly notify Savour of changes to ownership, address, bank account, tax status, FSSAI status, operating hours or other material onboarding information." },

  { kind: "section", num: "4", title: "RESTAURANT LICENCES AND FOOD SAFETY" },
  { kind: "paragraph", text: "The Restaurant Partner warrants that it holds and will maintain all registrations, licences and permissions required for its food business, including the appropriate FSSAI registration/licence. It shall display and provide accurate licence details where required." },
  { kind: "paragraph", text: "The Restaurant Partner shall prepare and handle food in compliance with the Food Safety and Standards Act, 2006, applicable rules, regulations and directions. It shall maintain hygienic premises, safe ingredients, appropriate storage and temperature controls, trained personnel, and lawful food handling and labelling practices." },
  { kind: "paragraph", text: "The Restaurant Partner shall not offer expired, adulterated, contaminated, unsafe or unlawfully restricted food. It shall promptly notify Savour of any food-safety incident, suspected contamination, regulatory inspection, suspension, cancellation or expiry affecting its operations." },
  { kind: "paragraph", text: "Savour may immediately disable ordering or temporarily suspend a listing where reasonably necessary to protect customers, respond to a food-safety concern or comply with law. The Parties shall cooperate with lawful investigations and customer-safety measures." },

  { kind: "section", num: "5", title: "MENU, PRICING AND AVAILABILITY" },
  { kind: "paragraph", text: "The Restaurant Partner is responsible for the accuracy of menu names, descriptions, images, portion information, vegetarian/non-vegetarian classification, known allergen information, prices, taxes and availability. It must have the rights required to use all submitted photographs, logos and content." },
  { kind: "paragraph", text: "The Restaurant Partner shall keep menu items and operating hours current and promptly mark unavailable items. It shall not knowingly publish misleading descriptions, images or prices, or charge a customer an amount different from the confirmed order total except through a customer-approved and lawfully documented adjustment." },
  { kind: "paragraph", text: "Any restaurant-funded discount or promotion requires the Restaurant Partner's approval. Savour-funded promotions shall be accounted for under the relevant campaign terms. No Party guarantees a particular number of orders, customers or revenue." },

  { kind: "section", num: "6", title: "ORDER ACCEPTANCE AND PREPARATION" },
  { kind: "paragraph", text: "The Restaurant Partner shall monitor incoming orders through the merchant application, dashboard or agreed notification channel. It shall accept or reject orders promptly, provide realistic preparation estimates, prepare accepted orders within the committed time, maintain order accuracy and update order status truthfully." },
  { kind: "paragraph", text: "The Restaurant Partner shall not accept orders it cannot reasonably fulfil, mark an order ready before it is prepared, or knowingly hand over an incomplete or incorrect order. It shall notify Savour promptly of delays, stock shortages or operational interruptions." },
  { kind: "paragraph", text: "Repeated avoidable rejection, late preparation, inaccurate fulfilment or false status updates may result in corrective action, reduced visibility, temporary suspension or termination, taking account of the circumstances and applicable law." },

  { kind: "section", num: "7", title: "PACKAGING AND HANDOVER" },
  { kind: "paragraph", text: "The Restaurant Partner shall pack food securely and hygienically using packaging suitable for the food and expected transport conditions, and shall comply with applicable packaging and food-safety requirements." },
  { kind: "paragraph", text: "The Restaurant Partner shall verify the order and hand it over to the designated customer or delivery provider. The Restaurant Partner remains responsible for preparation and packaging and for matters attributable to its operations. Responsibility for loss or damage during delivery shall depend on the delivery arrangement, the cause of the incident and applicable law." },

  { kind: "section", num: "8", title: "SAVOUR PLATFORM SERVICES" },
  { kind: "paragraph", text: "Subject to this Agreement and applicable law, Savour may provide restaurant discovery and listing, digital menu display, customer ordering interfaces, order notifications, merchant tools, order-status management, payment facilitation through supported providers, settlement reporting, customer-support coordination, ratings/reviews and promotional opportunities." },
  { kind: "paragraph", text: "Savour will use reasonable efforts to maintain platform availability but does not guarantee uninterrupted or error-free operation. Interruptions may arise from maintenance, updates, connectivity, payment-provider failures, security events or circumstances beyond reasonable control." },
  { kind: "paragraph", text: "Savour may improve, modify or discontinue platform features. Where a change materially affects the Restaurant Partner's use of the service, Savour will provide reasonable notice where practicable." },

  { kind: "section", num: "9", title: "COMMERCIAL TERMS AND COMMISSION" },
  { kind: "paragraph", text: "The initial commercial arrangement is commission-free: Savour's restaurant commission is 0% unless a different rate is expressly agreed in a written or electronically accepted commercial addendum. No new commission, subscription or recurring restaurant charge shall apply without prior disclosure and the Restaurant Partner's agreement." },
  { kind: "paragraph", text: "Payment gateway charges, delivery charges, taxes and other costs may apply only where disclosed and applicable to the selected arrangement. No undisclosed deduction may be made from restaurant settlements. Commercial terms are recorded in Schedule A." },
  { kind: "paragraph", text: "Any agreed change applies prospectively and shall not retrospectively alter completed transactions." },

  { kind: "section", num: "10", title: "CUSTOMER PAYMENTS AND RESTAURANT SETTLEMENTS" },
  { kind: "paragraph", text: "Where Savour collects customer payments, collection and subsequent settlement shall be carried out only through a payment arrangement lawfully available for the marketplace model and compliant with applicable RBI, payment-system, tax and other requirements. This Agreement does not itself authorise any regulated payment activity." },
  { kind: "paragraph", text: "Eligible restaurant settlements shall be calculated from completed transactions and the agreed commercial schedule, taking account of applicable refunds, valid cancellations, restaurant-approved discounts, agreed charges, taxes, payment-provider adjustments and other expressly authorised items." },
  { kind: "paragraph", text: "The settlement cycle and payment method shall be stated in Schedule A. Savour shall provide an order-level or consolidated settlement statement. The Restaurant Partner shall notify Savour of a statement discrepancy within seven calendar days of receipt. Undisputed amounts shall not be withheld solely because another transaction is under review." },
  { kind: "paragraph", text: "Savour may place a proportionate temporary hold on an affected amount where there is reasonable evidence of fraud, an incorrect settlement account, a payment dispute or a legal restriction. Savour shall communicate material settlement delays and use reasonable efforts to resolve them." },

  { kind: "section", num: "11", title: "GST, TAXES AND INVOICING" },
  { kind: "paragraph", text: "Each Party shall comply with tax laws applicable to its own activities and provide accurate tax information. The Restaurant Partner shall promptly notify Savour of any change in its GST registration status." },
  { kind: "paragraph", text: "Where restaurant services supplied through the platform are covered by Section 9(5) of the CGST Act, the e-commerce operator shall discharge the GST liability imposed on it in accordance with applicable law. The Restaurant Partner shall provide accurate information and reasonable cooperation for tax reconciliation and statutory reporting." },
  { kind: "paragraph", text: "GST on Savour's own commission, subscription, advertising, technology or other taxable services shall be accounted for separately from GST on restaurant services. Invoices and records shall be generated and maintained in accordance with applicable law. Neither Party shall issue or request misleading tax documents." },
  { kind: "paragraph", text: "Delivery charges, platform fees, discounts, packaging charges and other amounts shall be classified and taxed according to the actual supplier, contractual arrangement and applicable tax law; no blanket tax rate is created by this Agreement." },

  { kind: "section", num: "12", title: "DELIVERY AND FULFILMENT ARRANGEMENTS" },
  { kind: "paragraph", text: "Orders may be fulfilled through restaurant-managed delivery, independent third-party delivery providers, providers coordinated through Savour or another arrangement agreed by the Parties. The selected model and delivery charges shall be recorded in Schedule A or the order configuration." },
  { kind: "paragraph", text: "The Restaurant Partner shall make completed orders available for timely handover and cooperate in resolving delayed, missing, damaged or incorrectly delivered orders. Where an independent provider performs delivery, its service terms and responsibilities shall also apply. Savour does not guarantee the performance of an independent provider." },
  { kind: "paragraph", text: "Delivery fees and their tax treatment shall be identified separately and determined by reference to the actual supplier and applicable law." },

  { kind: "section", num: "13", title: "CANCELLATIONS, REFUNDS AND CUSTOMER COMPLAINTS" },
  { kind: "paragraph", text: "Order cancellation and refund eligibility shall be governed by Savour's customer-facing cancellation/refund policy, the order status, payment status, the reason for cancellation and applicable law. The policy shall be made available to the Restaurant Partner." },
  { kind: "paragraph", text: "Refunds may be considered for non-delivery, missing or incorrect items, material quality issues, food-safety concerns, duplicate payments, eligible cancellations and other valid claims. Savour may request evidence and investigate the complaint with the Restaurant Partner." },
  { kind: "paragraph", text: "Where an issue is reasonably attributable to the Restaurant Partner, a corresponding adjustment may be made in accordance with the disclosed policy and applicable law. Savour shall not impose arbitrary penalties or unsupported deductions. Refunds shall be processed through the applicable payment method and subject to provider timelines." },
  { kind: "paragraph", text: "The Restaurant Partner shall respond promptly to order-related enquiries. Serious food-safety complaints may result in immediate temporary suspension pending investigation." },

  { kind: "section", num: "14", title: "RATINGS, REVIEWS AND PLATFORM INTEGRITY" },
  { kind: "paragraph", text: "The Restaurant Partner shall not create, purchase or manipulate fake orders, ratings, reviews, customer accounts, engagement, discounts or promotional activity. It shall not threaten or improperly influence customers about reviews." },
  { kind: "paragraph", text: "Savour may moderate content that is unlawful, fraudulent, abusive or in breach of published platform policies. Savour may investigate suspected misuse and take proportionate action, including suspension or termination." },

  { kind: "section", num: "15", title: "CUSTOMER DATA AND PRIVACY" },
  { kind: "paragraph", text: "Customer information accessed through Savour may be used only for legitimate order fulfilment and other expressly authorised purposes with a lawful basis. The Restaurant Partner shall not sell, disclose or use customer information for unrelated marketing without required legal basis and consent." },
  { kind: "paragraph", text: "The Restaurant Partner shall apply reasonable security measures, restrict access to authorised personnel, retain information only as necessary and promptly notify Savour of suspected unauthorised access, loss or disclosure. Each Party shall comply with applicable privacy and data-protection laws." },
  { kind: "paragraph", text: "Customer information shall not be used to divert customers into unauthorised off-platform transactions or for unrelated solicitation." },

  { kind: "section", num: "16", title: "INTELLECTUAL PROPERTY AND BRAND RIGHTS" },
  { kind: "paragraph", text: "Each Party retains ownership of its own trademarks, software, brand assets, content and intellectual property. No ownership is transferred under this Agreement." },
  { kind: "paragraph", text: "The Restaurant Partner grants Savour a non-exclusive, royalty-free licence during the term to use the restaurant name, logo, photographs, menu and supplied content for listing, order fulfilment and promotion of the Restaurant Partner through Savour. The Restaurant Partner warrants that it has the necessary rights to provide these materials." },
  { kind: "paragraph", text: "The Restaurant Partner shall not copy, reverse-engineer or misuse Savour's proprietary technology, software, designs or confidential materials. Following termination, Savour shall discontinue ordinary promotional use of restaurant materials within a reasonable period, subject to lawful record retention and technical removal requirements." },

  { kind: "section", num: "17", title: "SUSPENSION AND TERMINATION" },
  { kind: "paragraph", text: "Savour may temporarily suspend ordering or a listing where required licences are invalid or expired, a material food-safety concern exists, fraud is suspected, customer safety is at risk, repeated fulfilment failures occur, a material breach is suspected or a lawful authority requires action. Where reasonably possible, Savour shall notify the Restaurant Partner and allow an opportunity to respond or remedy." },
  { kind: "paragraph", text: "Either Party may terminate this Agreement by giving 30 calendar days' written notice. Savour may terminate immediately for serious fraud, unlawful conduct, deliberate food-safety violations, repeated material breaches or regulatory requirements. The Restaurant Partner may terminate for Savour's material breach if Savour fails to remedy it within a reasonable period after written notice, subject to applicable law." },
  { kind: "paragraph", text: "On termination, new orders shall cease; pending orders shall be completed, cancelled or otherwise resolved; eligible settlements and refunds shall be reconciled; and confidential information shall be returned or deleted where legally permissible. Accrued rights and obligations survive termination." },

  { kind: "section", num: "18", title: "LIABILITY AND INDEMNIFICATION" },
  { kind: "paragraph", text: "The Restaurant Partner is responsible for claims and losses attributable to its food preparation, ingredients, hygiene, packaging, menu misrepresentation, employees, premises, breach of food-safety obligations, fraud, negligence or wilful misconduct." },
  { kind: "paragraph", text: "Each Party shall indemnify the other against third-party claims, losses and reasonable legal expenses arising from its own breach of this Agreement, negligence, fraud, wilful misconduct or violation of applicable law. The Party seeking indemnity shall give reasonable notice and cooperation. No settlement shall impose an admission or continuing obligation on the other Party without its prior written consent, not to be unreasonably withheld." },
  { kind: "paragraph", text: "Neither Party excludes or limits liability that cannot legally be excluded or limited, including liability for fraud, wilful misconduct, death or personal injury caused by negligence, or statutory obligations. Any agreed monetary cap must be expressly completed in Schedule A and reviewed by the Parties." },

  { kind: "section", num: "19", title: "CONFIDENTIALITY" },
  { kind: "paragraph", text: "Each Party shall protect non-public commercial, financial, technical and operational information received from the other and use it only for this Agreement. Disclosure is permitted to professional advisers under confidentiality duties or where required by law." },
  { kind: "paragraph", text: "These obligations continue for three years after termination, except for trade secrets and information protected for longer under applicable law." },

  { kind: "section", num: "20", title: "GENERAL TERMS, NOTICES AND DISPUTES" },
  { kind: "paragraph", text: "Neither Party is responsible for delay caused by events beyond reasonable control, including natural disasters, government restrictions, public emergencies and widespread infrastructure or network failures. The affected Party shall notify the other and take reasonable steps to minimise disruption." },
  { kind: "paragraph", text: "Neither Party may transfer its material contractual obligations without the other's prior written consent, except as part of a lawful restructuring or transfer of substantially all relevant business assets, subject to applicable law." },
  { kind: "paragraph", text: "Notices shall be sent to the postal and email addresses recorded in Part 1. The Parties shall first attempt to resolve disputes through good-faith discussions for 30 days. Either Party may then pursue lawful remedies. Nothing prevents urgent interim relief from a competent court." },
  { kind: "paragraph", text: "This Agreement and its schedules constitute the entire agreement on its subject matter. Any amendment must be recorded in writing or through a verifiable electronic acceptance process. If a provision is invalid, the remaining provisions continue to the extent legally permissible." },
  { kind: "paragraph", text: "This Agreement is governed by the laws of India. Subject to applicable law, courts of competent jurisdiction at Bharuch, Gujarat shall have jurisdiction." },

  { kind: "section", num: "21", title: "SIGNATURES AND ACCEPTANCE" },
  { kind: "paragraph", text: "By signing below, each signatory confirms that they have authority to bind the relevant Party, have read and understood this Agreement and its schedules, and agree to its terms. Complete all blanks and attach any agreed addenda before execution." },
  { kind: "paragraph", text: "FOR THE MARKETPLACE OPERATOR (SAVOUR)                                       FOR THE RESTAURANT PARTNER" },
  { kind: "paragraph", text: "Legal name: ___________________________               Restaurant legal name: _________________" },
  { kind: "paragraph", text: "Authorised signatory: __________________               Authorised signatory: __________________" },
  { kind: "paragraph", text: "Designation: __________________________               Designation: __________________________" },
  { kind: "paragraph", text: "Signature: ____________________________               Signature: ____________________________" },
  { kind: "paragraph", text: "Date: _________________________________               Date: _________________________________" },
  { kind: "paragraph", text: "Seal (if applicable): ____________________               Restaurant stamp: ______________________" },
  { kind: "paragraph", text: "WITNESS 1                              Name: ______________________________ Address: ______________________________________________" },
  { kind: "paragraph", text: "Signature: ___________________________               Date: _________________________________________________" },
  { kind: "paragraph", text: "WITNESS 2                              Name: ______________________________ Address: ______________________________________________" },
  { kind: "paragraph", text: "Signature: ___________________________               Date: _________________________________________________" },
  { kind: "pagebreak" },

  { kind: "section", num: "SCHEDULE A", title: "COMMERCIAL TERMS" },
  { kind: "notice", text: "Complete and initial this schedule before signing. Where a term is not applicable, write “N/A”." },
  { kind: "paragraph", text: "Restaurant commission: 0% initially; any future rate requires a separately accepted written/electronic addendum." },
  { kind: "paragraph", text: "Subscription fee: 0 initially, unless separately agreed: __________________________" },
  { kind: "paragraph", text: "Settlement cycle: Daily / T+1 / T+2 / Weekly / Other: __________________________" },
  { kind: "paragraph", text: "Settlement method: Verified bank account / approved payment-provider arrangement: __________________" },
  { kind: "paragraph", text: "Payment gateway charges: As disclosed by provider and agreed: __________________________" },
  { kind: "paragraph", text: "Delivery model: Restaurant-managed / independent provider / other: __________________________" },
  { kind: "paragraph", text: "Delivery fee and supplier: Supplier: __________________ Fee basis: __________________________" },
  { kind: "paragraph", text: "Restaurant-funded promotions: Only with prior restaurant approval; campaign details: __________________________" },
  { kind: "paragraph", text: "Savour-funded promotions: As per campaign terms communicated for the relevant promotion." },
  { kind: "paragraph", text: "Other agreed deductions: None unless itemised and accepted: __________________________" },
  { kind: "paragraph", text: "Liability cap (if agreed): __________________ / Not agreed (subject to legal review)" },
  { kind: "paragraph", text: "Restaurant Partner initials: ____________   Savour initials: ____________   Date: ____ / ____ / ______" },
  { kind: "pagebreak" },

  { kind: "section", num: "SCHEDULE B", title: "ONBOARDING DOCUMENT CHECKLIST" },
  { kind: "notice", text: "Mark each item and record verification status. Copies may be attached to this signed Agreement or securely retained in the merchant onboarding record." },
  { kind: "paragraph", text: "Restaurant legal/business name and address: Verified / Pending" },
  { kind: "paragraph", text: "Owner / authorised representative identity: Verified / Pending" },
  { kind: "paragraph", text: "PAN (where applicable): Verified / Pending / N/A" },
  { kind: "paragraph", text: "GSTIN / GST status: Verified / Unregistered / N/A" },
  { kind: "paragraph", text: "FSSAI registration/licence: Verified / Pending  No.: ___________________" },
  { kind: "paragraph", text: "Bank account and beneficiary verification: Verified / Pending" },
  { kind: "paragraph", text: "Menu and pricing: Approved / Pending" },
  { kind: "paragraph", text: "Restaurant photos / logo rights: Received / Pending" },
  { kind: "paragraph", text: "Operating hours and contact details: Confirmed / Pending" },
  { kind: "paragraph", text: "Delivery configuration: Configured / Pending" },
  { kind: "paragraph", text: "Merchant account and staff access: Active / Pending" },
  { kind: "paragraph", text: "Agreement accepted and signed: Yes / Pending   Date: __________________" },
  { kind: "paragraph", text: "Restaurant Partner confirmation: I confirm that the information and documents provided for onboarding are true and complete to the best of my knowledge. I will notify Savour promptly of any material change, including a change in FSSAI or GST status." },
  { kind: "paragraph", text: "Name: ____________________________________   Designation: _________________________________" },
  { kind: "paragraph", text: "Signature: __________________________________   Date: ______________________________________" },
  { kind: "paragraph", text: "Restaurant stamp (if applicable): __________________________________________________________" },
  { kind: "pagebreak" },

  { kind: "section", num: "SCHEDULE C", title: "ORDER, CANCELLATION AND SETTLEMENT OPERATING RULES" },
  { kind: "notice", text: "Operational summary to be read with the full Agreement and Savour's customer-facing policies." },
  { kind: "paragraph", text: "Order identification: Every order shall carry a unique Savour order ID. The merchant should verify the order ID, items, quantities, special instructions and fulfilment method." },
  { kind: "paragraph", text: "Acceptance and preparation: Accept only orders that can reasonably be fulfilled. Keep preparation estimates realistic and update status accurately. Notify Savour promptly about delays or stock issues." },
  { kind: "paragraph", text: "Handover: Check the order before handover. Seal and package food appropriately. Record or confirm handover through the merchant workflow where available." },
  { kind: "paragraph", text: "Cancellation: Follow the customer cancellation policy and the order status. Do not promise or process an off-platform refund for a Savour-paid order without coordinating with Savour." },
  { kind: "paragraph", text: "Refund evidence: Provide order details, preparation/handover status, photographs or other reasonable evidence requested for a complaint investigation." },
  { kind: "paragraph", text: "Settlement reconciliation: Review the settlement statement and raise a discrepancy within seven calendar days. Identify the order ID and disputed line item." },
  { kind: "paragraph", text: "Customer information: Use customer contact and delivery information only for fulfilment and other authorised purposes. Do not export, sell or reuse it for unrelated marketing." },
  { kind: "paragraph", text: "Food-safety escalation: Immediately report suspected contamination, food poisoning, allergen incidents, licence suspension or any other material safety issue." },
  { kind: "paragraph", text: "Restaurant Partner initials: ____________   Savour initials: ____________" },
  { kind: "pagebreak" },

  { kind: "section", num: "SCHEDULE D", title: "FOOD SAFETY AND RESTAURANT DECLARATION" },
  { kind: "notice", text: "To be completed by the Restaurant Partner's owner or authorised representative." },
  { kind: "paragraph", text: "I/We, the undersigned Restaurant Partner, declare and undertake that:" },
  { kind: "paragraph", text: "1. I/we operate the restaurant from the business address disclosed in Part 1." },
  { kind: "paragraph", text: "2. I/we hold and will maintain the FSSAI registration/licence and other permissions applicable to the food business." },
  { kind: "paragraph", text: "3. I/we will comply with the Food Safety and Standards Act, 2006, applicable rules, regulations and directions." },
  { kind: "paragraph", text: "4. I/we will maintain hygienic premises, safe ingredients, suitable storage, appropriate food handling and trained personnel." },
  { kind: "paragraph", text: "5. I/we will not knowingly supply unsafe, adulterated, contaminated, expired or unlawfully restricted food." },
  { kind: "paragraph", text: "6. I/we will keep menu descriptions and relevant ingredient/allergen information accurate to the best of our knowledge and as required by law." },
  { kind: "paragraph", text: "7. I/we will notify Savour promptly of any food-safety incident, regulatory action, or change, suspension, cancellation or expiry of a relevant licence." },
  { kind: "paragraph", text: "8. I/we will cooperate with lawful investigations, customer-safety measures and reasonable verification requests." },
  { kind: "paragraph", text: "Restaurant legal/business name: ______________________________________________________________" },
  { kind: "paragraph", text: "FSSAI licence/registration number: __________________________________________________________" },
  { kind: "paragraph", text: "Name of owner/authorised representative: ___________________________________________________" },
  { kind: "paragraph", text: "Signature: _______________________________________   Date: ____ / ____ / ______" },
  { kind: "paragraph", text: "Restaurant stamp (if applicable): ___________________________________________________________" },
  { kind: "pagebreak" },

  { kind: "section", num: "", title: "DOCUMENT CONTROL" },
  { kind: "paragraph", text: "Agreement title: Savour Restaurant Partner Agreement" },
  { kind: "paragraph", text: "Version: " + AGREEMENT_VERSION },
  { kind: "paragraph", text: "Document status: Execution draft — legal review and completion of blanks required" },
  { kind: "paragraph", text: "Attachments: Schedule A (Commercial Terms), Schedule B (Onboarding Checklist), Schedule C (Operating Rules), Schedule D (Food Safety Declaration)." },

  { kind: "section", num: "", title: "LEGAL BASIS FOR ELECTRONIC EXECUTION (IT ACT, 2000)" },
  { kind: "paragraph", text: "Section 10A: Contracts formed through electronic means are valid and enforceable." },
  { kind: "paragraph", text: "Section 5: An electronic signature is valid if it is reliable and appropriate for the purpose for which it was produced." },
  { kind: "paragraph", text: "This Agreement is executed electronically. Consent is recorded with a timestamp, IP address and user agent, and the signed PDF is hashed and stored as an immutable audit trail. That audit trail is evidence of consent." },
  { kind: "paragraph", text: "Gujarat stamp duty still applies to this Agreement. It is flagged here and is not auto-computed by the platform." },
];

export function agreementTextPlain(): string {
  return AGREEMENT_BLOCKS.map((block) => {
    switch (block.kind) {
      case "title": return block.text;
      case "subtitle": return block.text;
      case "notice": return block.text;
      case "section": return block.num ? `${block.num}. ${block.title}` : block.title;
      case "paragraph": return block.text;
      case "pagebreak": return "\f";
      default: return block.text;
    }
  }).join("\n");
}
