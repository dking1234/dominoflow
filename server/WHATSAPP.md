# WhatsApp notifications

DominoFlow sends WhatsApp messages through Meta's **WhatsApp Cloud API**. Meta charges per template
message at its regional rate; Meta's own test number is free for trying it out.

## 1. Get a token and a phone number id

1. Go to <https://developers.facebook.com/apps>, create an app of type **Business**, and add the **WhatsApp** product.
2. In **WhatsApp → API Setup** you get a free **test number**. Add your own phone under *To* and confirm it
   (in test mode Meta only delivers to numbers you list there).
3. Copy the **Phone number ID** → `WHATSAPP_PHONE_ID`.
4. The token on that page lasts 24 hours. For a lasting one: Business Settings → **System users** → add one,
   give it your app and WhatsApp account, and generate a token with `whatsapp_business_messaging` and
   `whatsapp_business_management` → `WHATSAPP_TOKEN`.

```
WHATSAPP_TOKEN=EAAG...
WHATSAPP_PHONE_ID=1234567890
DEFAULT_COUNTRY_CODE=255        # numbers typed as 07... become +255 7...
```

Run `npm run doctor`: it shows the business name and number when the token works.

## 2. Try it before your templates are approved

Set `WHATSAPP_TEMPLATE_NOTIFY=hello_world` and `WHATSAPP_TEMPLATE_VERIFY=hello_world`. Every message is then
Meta's "Hello World" sample, so you can check delivery end to end (the verification code won't be in it:
read it from the server log line `whatsapp code for ...` — only shown in this test mode).

## 3. Create the two DominoFlow templates

In **WhatsApp Manager → Message templates → Create template**, category **Utility**:

| Name | Language | Body |
| --- | --- | --- |
| `df_notification` | English (`en`) | `DominoFlow update: {{1}}. Details: {{2}}. Open DominoFlow to act on it.` |
| `df_verify` | English (`en`) | `Your DominoFlow code is {{1}}. It expires in 10 minutes. If you didn't ask for it, ignore this message.` |

For Swahili, create the same names in Swahili (`sw`) and set `WHATSAPP_LANG=sw`, for example:
`Taarifa ya DominoFlow: {{1}}. Maelezo: {{2}}. Fungua DominoFlow kuchukua hatua.`

Meta usually approves utility templates within minutes to a few hours. Then remove the `hello_world`
overrides.

## 4. People turn it on themselves

Each person opens **their profile → Notifications**, enters their number, and types the 6-digit code they
receive. Nothing is sent to a number until it is confirmed. At most `WHATSAPP_DAILY_CAP` (default 10)
messages per person a day; the rest wait for the morning digest.

Messages carry the task title and a link, never comments or file contents. Links point at `APP_URL`
(default `http://localhost:5173`); set it to the address people open DominoFlow with.
