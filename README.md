# Stay Hard · Market Sessions

Personal time-block tracker (Stay Hard), forex session overlay (Market), daily habit grid (Compounding effect) and reports.

Live site: https://prasadpsu-ui.github.io/Stay-hard/

- Hosting: GitHub Pages (this repo, main branch, root folder)
- Data: Firebase project "stay-hard-fee89" (Firestore, asia-south1) with Google sign-in
- Security: firestore.rules lets each signed-in user read/write only data/users/{their uid}
- firebase-config.js holds the public web config (safe to publish)

Without a Firebase config the app still works, saving to the browser only.
