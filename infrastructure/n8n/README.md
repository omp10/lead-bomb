# n8n templates

Four workflows that send enquiries into Appzeto AI. Each enquiry becomes a lead for the right sales agent, and its owner is alerted to call.

| File | Starts when |
|---|---|
| `website-form.json` | a website form posts to n8n |
| `google-sheet.json` | a row is added to a Google Sheet (columns Name, Company, Email, Phone, City, Country, Product, Message) |
| `justdial-sulekha-email.json` | a Justdial or Sulekha enquiry email reaches a Gmail mailbox |
| `facebook-lead-ads.json` | someone fills in a Facebook or Instagram lead ad |

If that Gmail mailbox is already connected to Appzeto AI itself, you do not need the Justdial template: the platform reads those emails directly. Running both would create each enquiry twice.

## Set up

1. In n8n: **Workflows → Import from File**, and pick a template.
2. Create a **Header Auth** credential: name `Authorization`, value `Bearer <token>`. The token is the `ENQUIRY_WEBHOOK_TOKEN` line in `.env` on the server.
3. Open **Send to Appzeto AI**: pick that credential, and replace `YOUR-DOMAIN` in the address.
4. Open the first step and connect your own account, sheet, page or form.
5. Run it once with a test entry, check it in **Leads → Enquiries**, then activate it.

Every enquiry needs a phone, an email or free text (`text`); anything else is refused with 400. `externalId` stops the same enquiry arriving twice. The address accepts 30 requests a minute from one server, so spread out large imports. Field names from Facebook depend on your form: check the first test and adjust them.

Use n8n on another machine, or n8n Cloud: this stack does not include it.
