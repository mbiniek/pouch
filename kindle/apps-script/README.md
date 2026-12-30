# Send to Kindle with Google Apps Script

Use the Firefox or Chromium build of Pouch in a current desktop browser. You need a Google account with Gmail, permission to deploy an Apps Script web app that can receive anonymous requests, and a Send-to-Kindle email address. A managed Workspace account may restrict public deployments.

This method is experimental. The browser and script have been tested together with simulated Google services. Actual Gmail delivery, large attachments and conversion on a Kindle still need verification.

## Set up one Google account

1. In [Amazon's Send to Kindle settings](https://www.amazon.com/sendtokindle/email), find your `@kindle.com` address. Add your Gmail account to the **Approved Personal Document E-mail List** in Amazon's **Personal Document Settings**.
2. Open Pouch **Settings**. To keep test articles locally, choose **Browser Bookmarks** in a fresh profile and save the settings. Switching accounts can delete existing local copies. An existing Windows helper connection keeps working. To try this method alongside it, use a separate profile. To switch methods in the same profile, disconnect first.
3. Under **Send to Kindle**, select **Google Apps Script** if a method selector appears. Open **Set up Google Apps Script**. The links there open plain text files bundled with this version of Pouch.
4. Open [Apps Script](https://script.google.com/home) as the Gmail sender. Create a private standalone project. Replace the contents of `Code.gs` with the bundled [Code.gs](Code.gs). In **Project Settings**, enable **Show "appsscript.json" manifest file in editor**. Replace the manifest with the bundled [appsscript.json](appsscript.json) and save. This enables the advanced Gmail service and requests only `gmail.send` and `userinfo.email`. Keep the default Apps Script Cloud project. If you use a standard Cloud project, [enable the Gmail API separately](https://developers.google.com/apps-script/guides/services/advanced#step_2_enable_the_google_cloud_api).
5. In **Project Settings → Script Properties**, add `KINDLE_ADDRESS` with your single `@kindle.com` address. In Pouch, click **Generate key**. Copy the full **Script property name** (for example `POUCH_8d90acb41f05`) and the 64-character **Profile key** into a second script property as its name and value. Save the properties. Keep this Pouch tab open until you connect. Never put the key in a URL, source file or screenshot.
6. In Apps Script, choose **Deploy → New deployment → Web app**. Choose **Execute as: Me** and **Who has access: Anyone**. Deploy and authorize your own reviewed script to see your email address and send email. If Google shows unexpected permissions or a different account, stop and check the project. Anyone can reach the URL; requests require a valid signature. Keep the project editor private.
7. Copy the web app URL `https://script.google.com/macros/s/…/exec` into Pouch. Use only a deployment you control. Choose **Connect Apps Script** and allow `script.google.com` (upload) and `script.googleusercontent.com` (receipt). Pouch verifies the connection without sending a book. Check **both** displayed addresses before sending.

For another browser profile, generate a new property name and key there. Add the pair alongside the existing properties in the **same** project and connect using the same deployment URL. Changing script properties does not require redeploying. Saved articles and keys do not sync between profiles.

## Send and verify

- Save a readable article from its tab with **+**. Click **Kindle**, or choose **Select articles → Send to Kindle (n)**. Only articles with local copies are eligible. Pouch builds one EPUB, including [pictures from the saved articles](../README.md#pictures-in-kindle-books). Approve new image sites when prompted. Local downloads remain offline.
- Keep Pouch open while it prepares the book. Gmail acceptance confirms submission. Check Gmail **Sent** and the Kindle library separately. An unknown result can mean Gmail has already sent the message. Check **Sent** before trying again. A new click creates a new request.
- Pouch caps the EPUB at 25,000,000 bytes. Uploads use base64 and take more space. Google quotas, deployment limits, memory and network speed can lower the practical limit. Each Apps Script request has a 25-second timeout. Try a smaller selection after checking **Sent**.
- If verification fails, check the project properties, deployment URL, **Anyone** access, sender authorization and the computer's clock. Signed requests expire after two minutes. If site access was removed, choose **Allow Apps Script access** in Settings.

## Privacy, updates and revocation

The project receives the complete EPUB and file name. It sends mail through Gmail only to `KINDLE_ADDRESS`. Pouch requires a matching signed response before uploading the book and checks the account and recipient again. The script keeps a short list of request IDs and expiry times in `RECENT_REQUESTS` to reject replays. Leave it intact. It does not save articles to Drive or log request bodies. Google and Amazon process the email and attachment. Someone with the web app URL could consume script execution quota even without a key.

The profile keeps the deployment URL, property name, addresses, local account and pairing identifier in local storage, and a non-exportable signing key in IndexedDB. This protects against accidental export, not access by someone controlling the profile or project. The browser does not receive Google's OAuth tokens.

**Disconnect** removes the local key and asks the script to delete the matching property. If offline, or if you lose access to a browser, delete that `POUCH_…` property manually in Apps Script. Other profile keys continue to work. Use a fresh key for a new connection. To change either address, disconnect first. To stop the service completely, archive its deployments and remove its authorization in your [Google Account](https://myaccount.google.com/connections).

To update the script, replace both project files with the versions bundled in Pouch, then use **Deploy → Manage deployments → Edit → New version → Deploy**. Review any authorization changes before accepting. Updating a deployment in place retains its URL.
