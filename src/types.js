/**
 * Seam types (JSDoc), documenting what callers must know — the interface, not
 * the implementation. Reference a type from another module by importing this
 * file inside that module's own doc block.
 */

/**
 * A person the brain talks to (creator, client or stranger).
 * @typedef {Object} Contact
 * @property {string} key                     wa_<phone> | tg_<id>
 * @property {'wa'|'tg'} channel
 * @property {string|null} phone
 * @property {string|null} tgId
 * @property {string|null} tgChatId
 * @property {string|null} tgUsername
 * @property {string} pushName
 * @property {'candidate'|'customer'|'unknown'|null} type
 * @property {string} stage                   new|probing|screening|awaiting_decision|active|rejected|pending_booking|booked|idle
 * @property {Object} profile                 name, age, city, availability, date, time, duration, location, budget…
 * @property {{source:'wa'|'tg', url:?string, fileId:?string, at:string}[]} photos
 * @property {{role:'user'|'assistant'|'owner', content:string, at:string}[]} conversation
 * @property {{tier:string, paidUntil:?string, history:Array}} membership
 * @property {{from:string, to:string, note:?string}[]} timeOff
 * @property {{status:'pending'|'verified', at:string, by:?string}|null} verified
 * @property {{enabled:boolean, consentAt:?string, feedPrice:?number, items:Array}} content
 * @property {boolean} rosterActive
 */

/**
 * A date between a client and a creator.
 * @typedef {Object} Booking
 * @property {string} id
 * @property {'pending'|'confirmed'|'declined'|'completed'} status
 * @property {string} customerKey
 * @property {string|null} escortKey
 * @property {string} companion
 * @property {string} date        fuzzy ("Saturday", "12 Dec")
 * @property {string} time
 * @property {string} duration
 * @property {string} location
 * @property {number|null} amount   parsed budget
 * @property {{at:string, status:'enroute'|'arrived'|'started'|'ended'|'safe', note:?string, by:?string}[]} timeline
 * @property {{stars:number, note:?string, at:string}|null} review         creator → client
 * @property {{stars:number, note:?string, at:string}|null} clientReview  client → creator
 * @property {{required:boolean, receivedAt:?string}} deposit
 */

/**
 * A content-shop purchase (item or monthly feed).
 * @typedef {Object} Purchase
 * @property {string} id
 * @property {'item'|'feed'} type
 * @property {string} creatorKey
 * @property {string} clientKey
 * @property {number} amount
 * @property {number} creatorShare
 * @property {'pending'|'paid'} status
 */

/**
 * The side-effect adapters the brain accepts (defaults to real channels).
 * Tests pass fakes to assert on sends without WhatsApp/Telegram.
 * @typedef {Object} Io
 * @property {(contact: Contact, text: string) => Promise<any>} send
 * @property {(contact: Contact, photo: Object, caption?: string) => Promise<any>} sendPhoto
 * @property {(text: string, extra?: Object) => Promise<any>} notify
 * @property {(photo: Object, caption?: string) => Promise<any>} notifyPhoto
 * @property {(chatId: number|string, text: string, extra?: Object) => Promise<any>} sendMessage
 * @property {(rows: Array<Array<[string, string]>>) => Object} keyboard
 * @property {(chatId: number|string, text: string, url: string) => Promise<any>} sendWithAppButton
 */
