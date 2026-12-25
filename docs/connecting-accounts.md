# Connecting your accounts

Runsheet posts through each platform's official API. Bluesky needs only a password made for the purpose. X, Meta and Threads want you to register an app of your own first, because Runsheet runs on your own Cloudflare account and has no shared app to lend you. You do that once per platform.

Do them in any order. Bluesky is the quickest way to see a real post go out.

| Platform | What you register | Costs money | Works from localhost |
| --- | --- | --- | --- |
| [Bluesky](#bluesky) | Nothing | No | Yes |
| [X](#x) | An app in the X console | Yes, per post | Yes, at `127.0.0.1` only |
| [Facebook, Instagram and ads](#facebook-instagram-and-ads) | One Meta app | Only the ads themselves | No, use the deployed app |
| [Threads](#threads) | The Threads part of a Meta app | No | No, use the deployed app |

The portals change their menus often. This guide was checked against the official documentation on 25 December 2026, without signing in to any portal, so a label may differ from what you see. Each section links the page it relies on. Where that page is unclear, this guide says so.

## Before you start

**1. Know your address.** Sign-ins return to `PUBLIC_URL`, the address of your deployed app, such as `https://runsheet.your-name.workers.dev`. Set it under `vars` in `wrangler.jsonc`, without a slash at the end, and deploy. Then open Runsheet at exactly that address when you connect accounts. In this guide, `<PUBLIC_URL>` stands for it.

**2. Know where the keys go.** Each platform gives you an id and a secret.

| Secret | From |
| --- | --- |
| `X_CLIENT_ID`, `X_CLIENT_SECRET` | X, the OAuth 2.0 Client ID and Client Secret |
| `META_APP_ID`, `META_APP_SECRET` | Meta, the main app id and secret |
| `THREADS_APP_ID`, `THREADS_APP_SECRET` | Meta, the separate Threads app id and secret |

For the deployed app, run this once for each name and paste the value when asked ([Cloudflare's page on secrets](https://developers.cloudflare.com/workers/configuration/secrets/)):

```sh
bunx wrangler secret put X_CLIENT_ID
```

For your own computer, put the same names in `.dev.vars` and restart `bun run dev`. Never commit that file or paste a secret into a chat.

**3. Copy callback addresses exactly.** A callback is where the platform sends you back after you approve. It has to match character for character, including `https` and the missing slash at the end.

| Platform | Callback |
| --- | --- |
| X | `<PUBLIC_URL>/api/connect/x/callback` |
| Facebook, Instagram and ads | `<PUBLIC_URL>/api/connect/meta/callback` |
| Threads | `<PUBLIC_URL>/api/connect/threads/callback` |

Accounts you connect are stored in the database of the copy you are using. One connected on your computer does not appear in the deployed app, or the other way round.

## Bluesky

1. Sign in to Bluesky and open [App passwords](https://bsky.app/settings/app-passwords). By hand: Settings, Privacy and security, App passwords.
2. Add one, name it Runsheet, and copy it. It looks like `xxxx-xxxx-xxxx-xxxx` and is shown once.
3. In Runsheet, open Accounts, choose **Connect Bluesky**, and enter your full handle (`shop.bsky.social`, or your own domain) and the app password.

Use an app password and not your real one. It can post, but it cannot delete the account or change how you sign in, and you can revoke it at any time ([AT Protocol, App Passwords](https://atproto.com/specs/xrpc#app-passwords)).

Everything works from localhost, media included.

## X

X charges for every post, from credits you buy in advance.

### What a post costs

| | Price |
| --- | --- |
| A post | $0.015 |
| A post with a link in it | $0.20 |

A link makes a post about 13 times as expensive, so consider leaving it out on X. X also lists small charges for things like reading a profile ($0.010) and media details such as alt text ($0.005). Prices are set by X and can change: [X API pricing](https://docs.x.com/x-api/getting-started/pricing).

### Set up the app

1. Sign in to [console.x.com](https://console.x.com) with your X account and accept the developer agreement ([Getting access](https://docs.x.com/x-api/getting-started/getting-access)).
2. Create an app. Give it a name, a description and a use case, such as "Publishes my own business's posts on a schedule".
3. In the app's settings, turn on user authentication with **OAuth 2.0**. If X asks for permissions, choose read and write.
4. As the type of app, choose **Web App, Automated App or Bot**. The other two types, Native App and Single Page App, get no Client Secret and will not work here ([Apps](https://docs.x.com/fundamentals/developer-apps)).
5. Add the callback `<PUBLIC_URL>/api/connect/x/callback`. If X asks for a website, use your business's site.
6. Copy the **OAuth 2.0 Client ID and Client Secret** at once, because X shows the secret only once. Save them as `X_CLIENT_ID` and `X_CLIENT_SECRET`. The API key, bearer token and access token are other things and are not used.

### Add credits

Buy credits in the console. In the same place:

- Set a **spending limit**, so a mistake cannot cost more than you decided.
- Consider **auto-recharge**. Without credits, X refuses every post until you add more. Auto-recharge does not start once the balance is at zero or below, so keep the threshold above that.

X currently gives $20 of free credit with a first purchase, under conditions and with an expiry date ([Free credits](https://docs.x.com/x-api/getting-started/free-credits)).

### Connect

Sign in to x.com with the account that should post. In Runsheet choose **Connect X** and approve. For a second account, switch on x.com first and connect again. The posts of every account you connect are paid from your app's credits.

### On your own computer

X does not accept `localhost` in a callback, but it does accept `127.0.0.1` ([Apps, callback URLs](https://docs.x.com/fundamentals/developer-apps#callback-urls)). To try it:

1. Add `http://127.0.0.1:5180/api/connect/x/callback` as a second callback in the X console.
2. In `.dev.vars`, set `PUBLIC_URL="http://127.0.0.1:5180"`.
3. Run `bun run dev --host 127.0.0.1` and open `http://127.0.0.1:5180`. You will need to sign in to Runsheet again at that address.

Posts sent this way are real and cost the same.

## Facebook, Instagram and ads

One Meta app covers all three. This is the longest of the four.

### What you need first

- A Facebook Page on which you can create posts. Runsheet posts to Pages, never to a personal profile.
- For Instagram, a [professional account](https://help.instagram.com/502981923235522) (business or creator) that is [linked to that Page](https://help.instagram.com/570895513091465). Personal accounts [cannot be used](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login#limitations).
- For ads, an ad account with a payment method.
- A web page with your privacy policy, and one that says how people can ask you to delete their data. A section of the same page will do.
- An app icon, square, between 512 and 1024 pixels.
- If you do business in the EU, contact details for a data protection officer.

Meta [asks for the last three](https://developers.facebook.com/documentation/development/create-an-app/threads-use-case#publish) before you can publish the app.

### Create the app

1. [Register as a Meta developer](https://developers.facebook.com/documentation/development/register) with the Facebook account that manages the Page.
2. Start at [Create an app](https://developers.facebook.com/apps/creation/). Do not put Facebook, FB, Instagram or similar in the name, because [Meta's naming rules](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/basic-settings) forbid it.
3. Choose these use cases. You can add one later but [never remove one](https://developers.facebook.com/documentation/development/create-an-app#what-are-use-cases):
   - **Manage everything on your Page**
   - **Manage messaging and content on Instagram**
   - **Create & manage ads with Marketing API**
   - **Access the Threads API**, if you also want Threads
4. For the business step, pick the business portfolio that owns your Page, if you have one. For your own business this is optional, except that Meta says a portfolio [must be verified before you can run ads](https://developers.facebook.com/documentation/development/create-an-app/marketing-api-use-cases).

Meta greys out use cases that do not go together but publishes no full list of which those are. If one of the four is greyed out, make a second app for Threads, which has its own keys anyway. The other three have to be in one app.

### Add the permissions

Open each use case, choose Customize, and add what is missing. Runsheet asks for all of these in one sign-in, so add them all, even if you do not plan to run ads.

| Permission | What for |
| --- | --- |
| `pages_show_list` | List your Pages |
| `pages_read_engagement` | Read the Page you post to |
| `pages_manage_posts` | Post to the Page |
| `instagram_basic` | Find the linked Instagram account |
| `instagram_content_publish` | Post to Instagram |
| `ads_management` | Create ads and switch them on |
| `business_management` | See Pages and ad accounts that belong to a business portfolio |

In the Instagram use case, choose **API setup with Facebook Login**, not the one with Instagram Login. An app [can have only one of the two](https://developers.facebook.com/documentation/development/create-an-app/instagram-use-case). Meta's pages spell one permission both `instagram_content_publish` and `instagram_content_publishing`. They mean the same one.

### Add the callback and copy the keys

1. In the left menu open **Facebook Login for Business**, then **Settings**. Under **Valid OAuth redirect URIs** add `<PUBLIC_URL>/api/connect/meta/callback` and save. Meta requires an [exact match and https](https://developers.facebook.com/documentation/facebook-login/security).
2. Open **App settings**, then **Basic**. Save the App ID as `META_APP_ID` and the App secret as `META_APP_SECRET`.
3. On the same page fill in the privacy policy, data deletion address, icon, category and contact email.

### Publish the app, or nobody else sees your posts

A new Meta app starts in Development mode. Posts it makes then are [visible only to people who have a role on the app](https://developers.facebook.com/documentation/development/build-and-test/app-modes). To you they look normal, which makes this easy to miss. They become visible to everyone when the app goes live.

Ads have the same condition. Meta refuses an ad for a post that was [created by an app in development mode](https://developers.facebook.com/documentation/ads-commerce/marketing-api/error-reference) (error 1885183).

So before you rely on it, open **Publish** in the left menu and publish the app. Older apps have a Development/Live switch at the top instead.

Then check it: send a test post, and open its link in a private browser window where you are not signed in.

### Do you need App Review?

For your own Page, Instagram and ad account: no.

| Who signs in to your Meta app | App Review |
| --- | --- |
| You, as the app's administrator | Not needed |
| A colleague you added under **App roles** | Not needed |
| Anyone without a role on the app or on the business that owns it, such as a client | Needed, along with business verification |

This is from Meta's pages on [App Review](https://developers.facebook.com/documentation/resp-plat-initiatives/individual-processes/app-review), [Instagram](https://developers.facebook.com/documentation/instagram-platform/app-review) and [ads](https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started/authorization).

**Where Meta's documentation is unclear.** Publishing and App Review are separate steps, but the pages do not agree on how they fit together:

- One says an app that only touches your own data [does not need to be published](https://developers.facebook.com/documentation/development/create-an-app/no-use-case). The app modes page above says posts stay hidden until it is. Publish it, because hidden posts are the worse surprise.
- One says business apps [have no modes at all](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/app-types). If you see neither Publish nor a Live switch, that is why. Do the private window check.
- The page on [Facebook Login for Business](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business) says going live needs advanced access to `public_profile`. If Meta asks for it, look for **Increase access** next to that permission.
- One warns that after going live, [permissions that were not reviewed stop working](https://developers.facebook.com/documentation/development/release). The App Review page says people with a role can still grant them. If posting fails after you publish, check that your account is still listed under App roles, then reconnect in Runsheet.

### Connect

1. In Runsheet, open Accounts and choose **Connect with Meta**.
2. Sign in with the Facebook account that manages the Page.
3. Select every Page, Instagram account and ad account you want to use, and leave every permission switched on. With Facebook Login for Business, refusing one means [the app gets none](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business).
4. Back in Runsheet, pick the accounts to add.

The sign-in for Pages and the Instagram accounts linked to them has no end date, though Meta can still end it, for example when you remove the app. The sign-in for ad accounts [lasts about 60 days](https://developers.facebook.com/documentation/facebook-login/guides/access-tokens/get-long-lived), so expect to connect with Meta again for ads.

### From localhost

Use the deployed app. Meta downloads your photos and videos from `PUBLIC_URL`, so [it has to be reachable from the internet](https://developers.facebook.com/documentation/instagram-platform/content-publishing). That rules out every Instagram post, since they all have media, and Facebook posts with media. Meta's login pages ask for https callbacks and do not say whether localhost is an exception.

## Threads

Threads belongs to Meta but has its own sign-in, its own id and secret, and its own list of testers.

### Set up the app

1. Use the Meta app from above with **Access the Threads API** added, or [create an app](https://developers.facebook.com/apps/creation/) with only that use case.
2. Open that use case, choose Customize, and add `threads_content_publish`. `threads_basic` is already there.
3. Open **Settings** in the same place ([Threads use case](https://developers.facebook.com/documentation/development/create-an-app/threads-use-case)). Add `<PUBLIC_URL>/api/connect/threads/callback` as a redirect address.
4. That form also has a deauthorize address and a data deletion address. Runsheet does not act on either, so give your privacy page for both.
5. Copy the **Threads app ID** and **Threads app secret** from the same page and save them as `THREADS_APP_ID` and `THREADS_APP_SECRET`. They are [not the main app id and secret](https://developers.facebook.com/documentation/threads/get-started#meta-app). Mixing them up is the easiest mistake to make here.

### Invite your own account as a tester

You need this even though the app is yours, because Threads accounts are separate from Facebook accounts.

1. In the app's dashboard open **App roles**, then **Roles**. Choose **Add People**, then **Threads Tester**, and enter your Threads username.
2. Sign in to Threads as that account, open [Account settings](https://www.threads.com/settings/account), then **Website permissions**, and accept the invitation ([Threads testers](https://developers.facebook.com/documentation/threads/get-started#threads-testers)).

As long as every account you post to is a tester, you do not need App Review. Without it the app can post [only for testers](https://developers.facebook.com/documentation/threads/posts#permissions).

The Threads pages do not say whether posts from an unpublished app are hidden from other people, as they are on Facebook. Send a test post and open its link in a private window. If it does not open, publish the app.

### Connect

In Runsheet choose **Connect Threads**, sign in, and approve both permissions.

### Keeping it connected

- A sign-in lasts 60 days, and Runsheet renews it by itself from 10 days before the end ([Long-lived tokens](https://developers.facebook.com/documentation/threads/get-started/long-lived-tokens)).
- If the Threads profile is **private**, Meta ends the permission after 90 days whatever Runsheet does, and you connect again. Public profiles do not have this.
- From **22 March 2027**, Meta allows [only public profiles of people over 18](https://developers.facebook.com/documentation/threads/overview#other-limitations) to use the Threads API. Make the profile public before then.

### Limits worth knowing

500 characters, where an emoji counts as 4 or more. Five different links in a post. 250 posts in 24 hours. Up to 20 photos and videos in a post, as JPEG, PNG, MP4 or MOV ([Posts](https://developers.facebook.com/documentation/threads/posts)). Runsheet checks these before you schedule.

### From localhost

Connect from the deployed app. Meta's [sample app](https://github.com/fbsamples/threads_api) says Threads needs https and does not accept `localhost` as a callback. Threads also downloads photos and videos from `PUBLIC_URL`, so posts with media need the deployed app in any case.

## When something goes wrong

| What you see | What to check |
| --- | --- |
| The platform says the callback or redirect address is wrong | It has to match the table at the top exactly: https, no slash at the end, the right platform |
| Runsheet says there are no app keys for a platform | Both secrets of that platform are set on the copy you are using. `bunx wrangler secret list` shows the names on the deployed app |
| Runsheet says you are at a different address | Open it at `PUBLIC_URL`, not at another domain that also reaches it |
| Threads refuses the sign-in | The account accepted the tester invitation, and the keys are the Threads ones |
| Meta's sign-in works but finds no accounts | You ticked the Page and the Instagram account, the Instagram account is professional, and it is linked to that Page |
| A post is live for you and nobody else can see it | The Meta app is not published |
| X refuses every post | Credits, and the spending limit |
| An account says it needs reconnecting | Connect it again, then retry any post that failed in the meantime |
| Every Meta account stopped at once | Meta [switches off apps](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/app-states#inactive) that nobody has used for 90 days. Restore it in the dashboard, then reconnect |
