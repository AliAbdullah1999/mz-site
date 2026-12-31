# MZ Bedding Store website

The catalogue website of MZ Bedding Store, a bedsheet shop in Multan that sends orders all over Pakistan. Visitors look through the designs, pick one and press a button that opens WhatsApp with the order already written. There is no basket, no payment and no customer account on the site.

The site is plain files. Five PowerShell scripts in `tools\` turn the sources in `src\` into the finished site in `public\`, and the web host publishes that folder exactly as it is. Nothing runs on the host.

## What you need

- Windows with Windows PowerShell 5.1, which is part of Windows.
- Google Chrome or Microsoft Edge. The photo tool uses it to write WebP pictures and the tests run in it.
- Git, to publish.

Nothing has to be installed with npm, pip or any other package manager.

## The five tools

Run them from the project folder, in PowerShell. Windows refuses to run scripts by default, and `-ExecutionPolicy Bypass` allows it for that one run only.

| Tool | Command | What it does |
| --- | --- | --- |
| Build | `powershell -NoProfile -ExecutionPolicy Bypass -File tools\build.ps1` | Writes the finished site into `public\` and a fingerprint of every file into `build-manifest.json`. |
| Preview | `powershell -NoProfile -ExecutionPolicy Bypass -File tools\preview.ps1` | Shows `public\` at http://localhost:8080/ and opens the browser. Stop it with Ctrl+C. |
| Check | `powershell -NoProfile -ExecutionPolicy Bypass -File tools\check.ps1` | Reads every file in `public\` and looks for mistakes. Changes nothing. |
| Test | `powershell -NoProfile -ExecutionPolicy Bypass -File tools\test.ps1` | Tests the site in a real browser. The complete run takes about twenty minutes. |
| Photos | `powershell -NoProfile -ExecutionPolicy Bypass -File tools\images.ps1` | Makes the web copies of new photographs. |

After any edit the order is: build, look at the preview, check. Run the tests before publishing anything larger than a price or a line of text.

Useful options:

- Preview: `-Port 8081` uses another port, `-NoBrowser` does not open the browser.
- Photos: `-Force` makes every copy again, also for photos that already have copies.
- Test: `-Only plain` tests one copy of the site, `-Tests shop-order,nojs` runs only those kinds of browser test, `-SkipSpeed` leaves out the loading-speed measurement, `-Report <file>` chooses where the report is written. Every run writes over the report, a shortened run too, so give a shortened run a report file of its own.

When the build finds a mistake it prints `BUILD STOPPED:` with the reason and writes nothing more. That can leave `public\` incomplete, because the old pages are removed before the new ones are written, so correct the mistake and build again before looking at the preview, checking or committing.

The preview only shows what the last build wrote. If a change does not appear, build again and refresh the page. Three more things about it:

- It answers on this computer only. A phone on the same Wi-Fi cannot open it.
- It reads the security headers once, when it starts. After a change to the Google settings, stop it and start it again.
- While the web address has a folder in it, as `https://name.github.io/mz-site` has, the "page not found" page comes up without its styles, because its links start with that folder. Judge that page on the live site.

## Where things are

| Path | What is in it |
| --- | --- |
| `site.config.json` | Settings for the whole site: web address, WhatsApp number, Google IDs. See [Settings](#settings). |
| `src\data\shop.json` | Everything the shop sells: ranges, designs, prices, and the wording of the WhatsApp messages. |
| `src\photos\` | The original photographs. |
| `src\static\images\` | The web copies of the photographs, written by the photo tool. |
| `src\static\css\`, `src\static\js\`, `src\static\fonts\` | Styles, scripts and fonts. Copied to `public\` as they are. |
| `src\pages\` | One file for each ordinary page. `_product.html` is the pattern for every design's own page. |
| `src\blog\` | One file for each article. |
| `src\partials\`, `src\layout.html` | The header, the footer and the frame that every page shares. |
| `public\` | The finished site. Never edit it by hand: the next build writes it again. |
| `build-manifest.json` | A fingerprint of every file in `public\`. |
| `tools\` | The five scripts, and `tools\tests\` with the code the browser tests run inside the pages. |
| `docs\` | The test tool writes its report here, as `docs\test-report.txt`. |
| `.github\workflows\pages.yml` | Publishes `public\` to GitHub Pages on every push to `main`. |

`public\` and `build-manifest.json` are kept in Git on purpose. The site is built on your computer, and the host publishes what was committed.

## Everyday jobs

### Change a price

Open `src\data\shop.json`. Most ranges have one price for every design in them: change `price` on the range. A design can carry its own `price`, which then wins over the price of its range.

The designs of the range marked `"sized": true` are sold in four sizes. Each of them has `prices` with one amount for each size. A size whose price is `null` is shown as "Price on WhatsApp".

Prices are plain numbers above zero, for example `2500`, without quotes, without "Rs." and without a comma. Then build.

The home page says in words that every design in a range costs the same. If one design gets a price of its own, change those sentences in `src\pages\index.html` too.

### Add a design

1. Choose an id for it, such as `pc-09`, in small letters, digits and dashes. The id is only for file names. Customers never see it: on the site and in every WhatsApp message a design goes by its name.
2. Put its photograph in `src\photos\` as `<id>-bed.jpg`, for example `pc-09-bed.jpg`.
3. Run the photo tool. It writes copies at several widths into `src\static\images\`, and `og-<id>.jpg`, the picture WhatsApp shows beside an order.
4. Add an entry under `products` in `src\data\shop.json`, below the four printed sets, which must stay the first four entries because the browser tests use them:

   ```json
   { "id": "pc-09", "range": "pure-cotton-double", "name": "Rose Trellis", "colour": "Red", "print": "small red roses on a cream trellis" }
   ```

   - `range` is the `id` of one of the ranges in the same file.
   - `name` must be different from every other design's name.
   - `colour` is the design's main colour, and must be one of the names in the `colours` list at the top of the file. The colour filter on the shop page uses it.
   - `print` is a few words on what the print shows. The build writes the page text, the page title and the photo's description from it.
5. Build, look at the preview, check.

The build writes the rest: the design's own page, its card in the shop, its place in the search and the filters, and its order message. For more control, an entry can also carry `title`, `slug` (the last part of the page address), `description` (a list of paragraphs), `metaDescription`, `images` (a list of photographs, each with `file` and `alt`) and `focus` (`left`, `right`, `top`, `bottom` or `lower`: the side of the photograph the square card should show). The four designs at the top of the list show most of these.

A design's page address is made from its title, which is its name followed by the `titleSuffix` of its range. Changing the name of a published design, or the `titleSuffix` of its range, changes the address, and old links stop working. Give the entry a `slug` with the old address to keep it.

Only one range is sold in sizes, and the site is written for that one. A new design in it needs `prices` with an entry for each size.

### Replace a photograph

The photo tool skips photographs that already have copies. Delete the old copies first: in `src\static\images\` the files that start with `<id>-bed-`, and `og-<id>.jpg`. Put the new original in `src\photos\` under the same name, run the photo tool and build.

On a host that reads `_headers`, browsers keep pictures for 30 days, so a returning visitor can go on seeing the old photograph for a while. A new file name avoids that: name the new photograph differently and list it under `images` on the design.

### Take a design out

Delete its entry from `products`, and its id from the `featured` list if it is there. Build. Its photographs can stay in `src\photos\`.

### Add a range

Add an entry under `ranges` with `id`, `name` (the heading in the shop), `short` (its short name for the price list and the list of ranges; words after a comma are shown in the price list only), `unit` (what one of them is called in the order message), `titleSuffix` (the words after a design's name in its page title), `beds` (the bed sizes it is made for, by the ids under `sizes`), `price`, and `pack` (what is in the pack, or `""`). Ranges appear in the shop in the order they are written.

### Change the home page selection

`featured` in `src\data\shop.json` lists the ids of the designs shown on the home page and at the end of each article.

### Change what the WhatsApp messages say

The opening words are under `messages` in `src\data\shop.json`. The labels inside an order ("Design:", "Size:", "Item:", "Price:") are written in the code, in `tools\build.ps1` and in `src\static\js\site.js`, and must say the same in both.

The number the messages go to is `business.whatsapp` in `site.config.json`. The browser tests know the shop's number, name, slogan, town and country as they are today (`tools\tests\probe.js` and `tools\tests\runner.js`). After changing one of these, change it there as well, or the tests report failures.

### Add an article

1. Copy one of the files in `src\blog\` and rename it. The file name becomes the address: `my-new-guide.html` is published at `/blog/my-new-guide/`. Use small letters, digits and dashes.
2. Fill in the note at the top of the file. Every line not marked optional is required:

   | Line | Meaning |
   | --- | --- |
   | `title` | The heading of the article. |
   | `description` | One or two sentences for search engines, 120 to 160 characters. The check fails fewer than 70 or more than 170. |
   | `excerpt` | The sentence shown under the title on the blog page. |
   | `published` | The date, as `2027-01-15`. Articles are listed newest first. |
   | `image`, `image_alt` | The photograph for the article, by its name without width or ending (for example `design-1050-bed`), and a description of it. |
   | `order` | Optional. Decides the order of articles with the same date: the smaller number comes first. |
   | `updated` | Optional. The date of the last change. |
   | `related` | Optional. Ids of designs to show at the end, separated by commas. Without it the first four of `featured` are shown. |
   | `crumb`, `seo_title` | Optional. A shorter name for the trail of links above the heading, and a different title for search engines. The build adds the shop's name to the end of `title`, and the check fails a title of more than 70 characters in all, so a long title needs a shorter `seo_title`. |

3. Write the text under the note in plain HTML: `<p>`, `<h2>`, `<ul>`. Do not write an `<h1>`: the build makes the heading from `title`, so the text starts at `<h2>`. A picture inside the text is written as `{{picture file-name | what the picture shows}}`.
4. Build, look at the preview, check.

The build puts the article on the blog page, on the home page while it is one of the three newest, under other articles and in the sitemap. The three rules under [Change the text of a page](#change-the-text-of-a-page) hold for an article too.

### Change the text of a page

Edit its file in `src\pages\` and build. The note at the top of each page holds its address (`path`), its `title` and its `description`, and these three are required. The menu is in `src\partials\header.html` and the footer in `src\partials\footer.html`.

Other lines a page note can have:

| Line | Meaning |
| --- | --- |
| `nav` | The menu entry the page belongs to, which is then marked in the menu: `home`, `shop`, `blog`, `contact` or `none`. |
| `crumb` | The page's name in the copy of the trail of links that search engines are given. The trail a visitor sees above the heading is typed in the page itself, and its last item must say the same words. |
| `image`, `image_alt` | The picture shown when the page is shared, a file in `src\static\images\` such as `og-home.jpg`. |
| `banner` | The photograph behind the page heading, by its name without width or ending (for example `ss-04-bed`). The page must contain `{{{banner_picture}}}` where the photograph goes. |
| `schema: business` | Gives search engines the shop's details with the page. Only the contact page uses it. |
| `index: false` | Asks search engines not to list the page and keeps it out of the sitemap. The "page not found" page uses it. |

Pages are written in HTML with five additions: `{{name}}` puts in a value, `{{{name}}}` puts in a value that is itself HTML, `{{> name}}` puts in the file `src\partials\name.html`, `{{#if name}} ... {{else}} ... {{/if}}` shows one of two parts, and `{{picture file-name | what the picture shows}}` puts in a photograph. An "if" cannot sit inside another "if". The build stops with a message when a page uses a name that does not exist.

Three rules hold in a page and in an article:

- A link to another page of the site starts with `{{root}}`, as in `{{root}}shop/`, and never with `/`. The link to the home page is `{{home}}`. The site may live in a folder of its host, and the check fails a link that leaves that folder.
- A link to another website passes the check only when its host is on the list `$allowedHosts` in `tools\check.ps1`.
- The browser tests know the four menu links and the main headings of the home, shop and contact pages word for word. After changing one of those, change it in `tools\tests\probe.js` and `tools\tests\runner.js` as well.

### Add a page

1. Copy `src\pages\disclaimer.html`, a plain page of text, to a new file in `src\pages\`. A file whose name starts with `_` is skipped.
2. In the note at the top set `path`, which is the page's address, such as `/about/`: small letters, digits and dashes, with a slash at each end. Set `title` and `description` too, both different from every other page's. The shop's name is not added to the title of a page, so write it in.
3. Change `crumb` in the note, and the last item of the trail of links in the page, to the page's name.
4. Link to the page. The check fails a page that cannot be reached by links from the home page. The "Explore" list in `src\partials\footer.html` is the easy place. A fifth link in the menu, or in the list of policies at the bottom, also needs the tests changed, which expect four in each.
5. Build, look at the preview, check.

## Settings

Everything in `site.config.json`. Nothing in it is a secret. Build after changing a value.

| Setting | What it does |
| --- | --- |
| `siteUrl` | The address the site is published at. It starts with `https://` and has no slash at the end. An address with a folder, such as `https://name.github.io/mz-site`, is allowed. Left empty, the site still builds, but without `sitemap.xml`, without the tags that give a shared link its picture, and without the page address in order messages. |
| `siteName`, `slogan` | The shop's name and its slogan. The name is also typed out in the titles and descriptions at the top of the pages, in the labels of the logo and in the story on the home page, so a new name has to be changed there by hand as well. |
| `designedBy` | The name in the footer line "Designed by ...". Left empty, the line is left out. |
| `business.whatsapp` | The number orders go to: 10 to 15 digits, with the country code, no `+` and no spaces. It cannot be left empty. |
| `business.whatsappDisplay` | The same number as visitors read it. |
| `business.locality`, `country` | The town the shop is in and the country it serves. Both are printed on many pages. |
| `business.legalName`, `email` | The registered name, if it differs from the shop's name, and an email address. Both are used in the policy pages. |
| `business.streetAddress`, `region`, `countryCode` | Shown on no page. They go into the details the site gives to search engines. |
| `business.mapsUrl`, `mapsIsExactShopPin` | A Google Maps link to the shop. It is used only when `mapsIsExactShopPin` is `true`, and then it is given to search engines as the shop's place. No page shows a map link. |
| `business.mapsLabel` | Not used by any page at present. |
| `verification.googleSearchConsole`, `bingWebmaster` | The code Google Search Console or Bing Webmaster Tools gives to prove the site is yours. Paste the code alone, not the whole tag. The build writes it into the home page. |
| `analytics.ga4MeasurementId` | A Google Analytics ID, which looks like `G-AB12CD34EF`. Empty means Analytics is off. |
| `analytics.gtmContainerId` | A Google Tag Manager ID, which looks like `GTM-AB12CD3`. Empty means it is off. When both IDs are filled in, Tag Manager is used and Analytics has to be set up inside it. |
| `adsense.publisherId` | The AdSense publisher ID: `ca-pub-` followed by 16 digits. The build also writes it into `ads.txt`. |
| `adsense.showAds` | `true` or `false`. Advertisements appear only when this is `true`, the publisher ID is filled in and at least one slot has its number. |
| `adsense.slots` | The number AdSense gives each advertisement. There are three places: `home-mid`, `shop-after-collection` and `article-end`. |
| `consent.askAgainAfterDays` | After how many days a visitor is asked about privacy again: 1 to 395. Any other value counts as 180. |
| `legal.hostingCompany` | The name of the hosting company, for one sentence of the privacy policy. |
| `legal.policiesLastUpdated` | The date shown as "Last updated" on the four policy pages, written as `2026-12-26`. It cannot be left empty. |

While Analytics, Tag Manager and advertising are all off, the site loads nothing from any other website and shows no privacy bar. When one of them is switched on, visitors are asked first, and nothing from Google starts until they have chosen.

A file named `.env` in the project folder can override five of the settings for one computer: `MZ_SITE_URL`, `MZ_GA4_ID`, `MZ_GTM_ID`, `MZ_ADSENSE_PUBLISHER_ID` and `MZ_ADSENSE_SHOW_ADS`. Git leaves that file out of the repository.

## How the photograph travels with an order

WhatsApp does not let a website attach a picture to a message. The site does the next best thing. Each order message ends with the address of the design's page, and WhatsApp turns that address into a small card with the design's photograph, in the chat, before the customer presses send.

Three things have to be true for that card to appear: `siteUrl` is set, the site is published at that address, and the design has its `og-<id>.jpg` picture, which the photo tool makes from `<id>-bed.jpg`. WhatsApp fetches the picture from the live site, so the card cannot be seen in the local preview.

## Publishing

Publishing is a push to the `main` branch. `.github\workflows\pages.yml` then uploads the `public\` folder to GitHub Pages. Nothing is built on GitHub, so the routine is:

1. Build, look at the preview, check.
2. Commit everything, including `public\` and `build-manifest.json`.
3. Push to `main`.
4. On GitHub, under Actions, see that the run named "Publish website" has finished.

In the repository on GitHub, under Settings, Pages, the source must be set to "GitHub Actions". While it is still "Deploy from a branch", GitHub publishes the whole project folder after every push, and the address shows "404" or this file in place of the shop. The workflow then publishes the right folder again straight afterwards, but the setting should be changed.

### The web address

GitHub's free address has the form `https://<account>.github.io/<repository>`. That is an address with a folder, and `siteUrl` must match it exactly, capital letters included.

Search engines look for `robots.txt`, and advertising networks for `ads.txt`, at the top of a host only. At an address with a folder the two files therefore count for nothing until the site has a domain of its own. That is one reason to hand in the sitemap yourself, as listed under [After publishing](#after-publishing).

To move to a domain of your own:

1. In the repository on GitHub, under Settings, Pages, enter the domain, and set the DNS records at the domain's registrar as GitHub describes there. No `CNAME` file is needed: GitHub ignores that file for a site published by a workflow, and the check fails if one is put into `public\`.
2. Change `siteUrl` in `site.config.json` to the new address, for example `https://www.example.com`.
3. Build, check, commit and push.

Step 2 matters. The sitemap, the page addresses given to search engines, the link pictures, the address in every order message and the links of the "page not found" page are written from `siteUrl` at build time, so a site moved without it keeps pointing at the old address. Do steps 2 and 3 as soon as the domain works.

### Another host

Any host for plain files will do. On Cloudflare Pages or Netlify, connect the repository, leave the build command empty and give `public` as the folder to publish. Set `siteUrl` to the address the site has there and build before the first push. `.github\workflows\pages.yml` goes on publishing to GitHub Pages at every push until the file is deleted or Pages is switched off in the repository.

The build writes `public\_headers`, a file those two hosts read. It sets the security headers and how long browsers may keep styles, scripts, fonts and pictures. GitHub Pages does not read it: the site works the same there, without those headers. The local preview sends the same headers, apart from the two rules that force https, which cannot work on `localhost`, so a page that works in the preview works on such a host too.

### After publishing

The tests run on this computer only. These need a look on the live site:

- Open the site on a phone and open one design.
- Press its order button. WhatsApp should open with the message written, and show the card with the design's photograph.
- Open an address that does not exist and see that the "page not found" page appears, with its styles.
- In Google Search Console, add the site and hand in `sitemap.xml`.
- If Analytics, Tag Manager or advertising is switched on, say yes on the privacy bar and then look for the visit in Google's own reports. The tests cannot reach Google.

## Testing

`tools\check.ps1` needs no browser and takes less than a minute. It looks for links that lead nowhere, WhatsApp links that do not go to the shop's number, pages without a title or description, anything loaded from another website, files that should not be public, and a sitemap, `robots.txt`, `ads.txt` or `_headers` that does not match the settings.

`tools\test.ps1` builds six temporary copies of the site: `plain` with nothing optional switched on, `ga` with Analytics on, `gtm` with Tag Manager on, `ads` with advertising on, `account` with an AdSense account connected but advertisements off, and `full` with everything on. It opens their pages at phone, tablet and desktop width: every page of `plain` at all three, every page of `full` at two, chosen pages of the others. It presses the buttons, fills in the order form, makes privacy choices and tries hostile input. Then it measures how fast the main pages load on a slow phone connection. The copies use made-up IDs and are deleted at the end, and the test browser can reach this computer only, so nothing is sent to Google, WhatsApp or anyone else.

The copies are built from `src\` and `site.config.json` as they are at that moment, so the tests need no build first and leave `public\` alone. Only `full` has a web address, a made-up one without a folder. The folder form of the address, which the site has on GitHub's free address, is covered by `tools\check.ps1` and by the look at the live site.

The result is printed and saved in `docs\test-report.txt`. The loading-speed figures are measurements, not checks: they cannot fail the run.

## What the site holds to

The checks and tests enforce these, so a change that breaks one of them fails:

- A bedsheet design is known by its name. Its number or code appears in no text on a page and in no message.
- Every price on a page comes from `src\data\shop.json`.
- Pages carry no styles or scripts written into the HTML, and load nothing from other websites unless Analytics or advertising is switched on in the settings.
- The site works with JavaScript switched off. Every design is listed and every order link is ready in the page.
- The browser stores one thing, the visitor's privacy choice.
- Every picture that shows something has a description, every picture has its real size, and every button and link can be reached and seen with the keyboard.

## Credits

Designed by ShaoorSoft Solutions.

The fonts are Cormorant Garamond and Jost, used under the SIL Open Font License. The licence texts are in `src\static\fonts\`.
