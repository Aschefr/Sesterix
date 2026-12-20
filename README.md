# Sesterix 🏦

> Anciennement **OmniBank Local** · Formerly **OmniBank Local**

<p align="center">
  <a href="#-français">Français</a> • 
  <a href="#-english">English</a>
</p>
---

# 🇫🇷 Français

[![Version](https://img.shields.io/badge/version-1.22.0-blue.svg)](https://github.com/Aschefr/Sesterix/releases)
[![Publisher](https://img.shields.io/badge/éditeur-Amify_Studio-purple.svg)](https://amify-studio.fr)
[![Tech](https://img.shields.io/badge/stack-FastAPI%20%7C%20Tauri%20%7C%20Ollama-orange.svg)](#)
[![Site](https://img.shields.io/badge/site-sesterix.amify--studio.fr-e7b24f.svg)](https://sesterix.amify-studio.fr)

**Sesterix** est une solution de gestion de finances personnelles et associatives ultra-privée, conçue pour ceux qui exigent un contrôle total sur vos données. Alliant la puissance d'un tableur à l'intelligence d'une IA locale, elle transforme votre gestion financière en une expérience fluide et sécurisée.

🌐 **Le site de Sesterix : [sesterix.amify-studio.fr](https://sesterix.amify-studio.fr)**, pour découvrir l'application en captures et en vidéos, et l'installer.

![Cockpit](screenshots/01_cockpit.png)

> [!CAUTION]
> **Avertissement** : La sécurité du code n'a pas fait l'objet d'un audit indépendant. Utilisez cette application à vos propres risques et uniquement dans un environnement local sécurisé.

> [!TIP]
> **Chiffrement du disque recommandé** : La base de données SQLite stocke vos données financières en clair sur le disque. Pour une protection optimale, activez le chiffrement intégral de votre disque (BitLocker sous Windows, LUKS sous Linux, FileVault sous macOS).

---

## 🌟 Pourquoi Sesterix ?

*   **0 Cloud, 100% Offline** : Vos données restent physiquement sur votre machine. Aucune télémétrie, aucun tracking.
*   **IA Locale & RAG** : Vos transactions sont vectorisées en local pour permettre un dialogue fluide avec votre historique financier via **Ollama**.
*   **Contrôle Total des Catégories** : Règles automatiques, détection intelligente de patterns et classification assistée.
*   **Visualisations Riches** : Graphiques financiers clairs (Chart.js) et tableau virtuel pour les historiques volumineux.
*   **Conçu pour Durer** : Base SQLite standard et exports universels (CSV, JSON).

---

## ✨ Fonctionnalités Clés

### 🏗️ Configuration Simplifiée (Setup Wizard)
Dès le premier lancement, un **Assistant d'Initialisation** vous guide pour configurer vos comptes, vos préférences et connecter votre instance Ollama.

![Setup Wizard](screenshots/01_wizard_acceuil.png)

### 📈 Analytique & Gestion Quotidienne
*   **Cockpit & Journal** : Le Cockpit résume votre cycle en un coup d'œil (reste à vivre, rythme de dépense, patrimoine net, prévision de la prochaine période) et **le point** dit en deux ou trois phrases ce qui change cette période et ce qui demande attention, avec ou sans IA. Le Journal liste les opérations à saisir et rapprocher.
*   **Historique Virtualisé** : Gérez des milliers de transactions avec une fluidité parfaite grâce au rendu ultra-rapide.
*   **Rapprochement Intelligent** : Un système visuel pour pointer vos opérations. Comparez d'un coup d'œil vos relevés bancaires (avant) et votre comptabilité propre (après).

| Saisie d'opération | Historique | Rapprochement |
| :---: | :---: | :---: |
| ![Saisie d'opération](screenshots/02_dashboard_saisie_operation.png) | ![Historique des transactions](screenshots/03_historique.png) | ![Dashboard avec rapprochement](screenshots/02_dashboard_après_rapprochement.png) |

### 🎯 Budget & Enveloppes
Suivez vos dépenses par catégories ou par projets avec un système d'enveloppes visuel. L'IA peut même vous suggérer des budgets basés sur vos habitudes.

| Vue Budget | Détail Budget | Suggestions IA |
| :---: | :---: | :---: |
| ![Vue Budget](screenshots/05_budgets.png) | ![Détail d'un budget](screenshots/05_budgets_detail.png) | ![Suggestions IA pour budgets](screenshots/05_budgets_suggestion_ia.png) |

### 🧭 Auto-Pilote & Synchronisation Bancaire
*   **Relevés automatiques** depuis votre banque (Woob, en local), coffre-fort chiffré, connexion guidée dès l'assistant de démarrage.
*   **Auto-Pilote** : catégorise, rapproche, crée et entretient vos récurrences ; chaque décision figure dans un journal et s'annule en un clic, et des **points de restauration** refont un relevé mal traité.
*   **Récurrences** : échéancier en tableau ou chronogramme, prévisions qui suivent les changements de prix, « Retirer de la série » pour une opération rangée par erreur.

| Journal de l'Auto-Pilote | Chronogramme des récurrences |
| :---: | :---: |
| ![Journal de l'Auto-Pilote](screenshots/13_autopilote_journal.png) | ![Chronogramme des récurrences](screenshots/08_recurrences_chronogramme.png) |

### 🤖 Intelligence Artificielle Locale
Interagissez avec votre assistant financier personnel via Ollama. Grâce au RAG (Retrieval-Augmented Generation), l'IA accède à vos données pour répondre précisément. Elle peut même vous soumettre des **propositions d'actions interactives** directement dans le chat.

![Chat IA](screenshots/07_chat_ia.png)

### 📊 Synthèse & Export PDF
Analysez vos finances en **tableaux** (catégories × mois) ou en **graphiques** (répartition des dépenses, entrées et sorties par mois, évolution du solde comparée aux années précédentes, moyennes et rythme), et générez des **rapports PDF haute fidélité**, parfaits pour un suivi comptable rigoureux ou un partage sécurisé.

| Tableaux | Graphiques | Export PDF |
| :---: | :---: | :---: |
| ![Synthèse en tableaux](screenshots/04_synthèse.png) | ![Synthèse en graphiques](screenshots/04_synthèse_graphiques.png) | ![Export PDF](screenshots/04_synthèse_export_pdf.png) |

### 🛠️ Administration & Personnalisation
Prenez le contrôle total de votre structure financière grâce à des outils de gestion flexibles.

| Comptes | Catégories | Récurrences | Configuration |
| :---: | :---: | :---: | :---: |
| ![Gestion des comptes](screenshots/10_comptes.png) | ![Gestion des catégories](screenshots/09_catégories.png) | ![Opérations récurrentes](screenshots/08_recurrences.png) | ![Configuration globale](screenshots/11_configuration.png) |

![Propagation des modifications](screenshots/08_recurrences_modification_propagé.png)

---

## 🏢 Mode Organisation (Associations / CSE)

Sesterix propose un **mode organisation** conçu pour les associations, comités d'entreprise (CSE) et petites structures ayant besoin d'un suivi multi-utilisateur.

*   **👥 Multi-utilisateur sans mot de passe** : Chaque membre (trésorier, adjoint, secrétaire…) sélectionne son profil au lancement.
*   **📋 Audit intégré** : Chaque opération enregistre automatiquement qui l'a créée et qui l'a modifiée en dernier.
*   **🔑 Licence requise** : L'activation du mode organisation nécessite une clé de licence.

> Le Mode Organisation est momentanément hors de la vente, pour une durée indéterminée. Si vous disposez déjà d'une licence, saisissez votre clé dans la Configuration.

---

## 🚀 Installation

### 🖥️ Windows (Recommandé)
Téléchargez le dernier installateur `.msi` depuis la page des [Releases](https://github.com/Aschefr/Sesterix/releases).

### 🐳 Docker
Image prête à l'emploi (amd64 et arm64), par exemple pour Unraid ou un NAS : `aschefr/sesterix:latest`, port `8434`, données dans le volume `/app/data`. L'ancienne image `aschefr/omnibank-local` reçoit les mêmes versions jusqu'à fin mars 2027 : pour passer à la nouvelle, il suffit de remplacer le nom de l'image, le volume et le port ne changent pas.

Depuis les sources :
```bash
docker-compose up -d --build
```
Accédez à l'interface sur `http://localhost:8434`. Le `docker-compose.yml` n'écoute que sur la machine locale : pour y accéder depuis un autre appareil du réseau (téléphone, autre PC), lancez-le avec `SESTERIX_BIND_IP=0.0.0.0`.

> **Avant d'ouvrir l'accès à d'autres appareils** : sans code PIN, un profil est ouvert à tout le réseau, et depuis l'extérieur il faut un accès chiffré (`https://`). Voir [Serveur Docker : ce qu'il faut savoir](docs/fr/pages/16_SECURITE_PIN_ET_SAUVEGARDES.md#-serveur-docker--ce-quil-faut-savoir) (PIN, `SESTERIX_PASSWORD`, `SESTERIX_ALLOWED_HOSTS`, `PUID`/`PGID`).

---

## 🛠 Stack Technique

*   **Backend** : Python (FastAPI), SQLAlchemy, Pandas.
*   **Frontend** : React, TypeScript, Vite, Chart.js.
*   **Desktop** : Tauri (Wrapper Rust).
*   **IA** : Ollama (Support Texte & Vision).

## 🆕 Nouveautés récentes (v1.4 à v1.12)

* **🧭 Le point du Cockpit** : deux ou trois phrases sur la période de paie (reste à vivre par jour, échéance annuelle qui tombe, prix qui change, échéance en retard, prochaine période), avec ou sans IA, et « Approfondir avec l'IA ». Il remplace les bilans périodiques en mode personnel.
* **📊 Synthèse en graphiques** : barres classées ou anneau, entrées et sorties d'un compte, évolution du solde comparée aux années précédentes, moyennes et rythme ; la page Tendances y est intégrée, l'export PDF suit.
* **⏪ Auto-Pilote réversible** : points de restauration avec rejeu d'un lot, journal en grand livre sur ordinateur, « ce qui a suivi » une annulation, rangements dans une récurrence visibles et annulables.
* **🔁 Récurrences fiables** : dès le premier mois pour les charges fixes, rattachement seulement au même marchand, prévisions qui suivent le nouveau montant, « Créer une nouvelle série » et « Retirer de la série ».
* **👥 Plusieurs personnes, un serveur** : chaque appareil garde son profil, avec son PIN et sa session déverrouillée.
* **🏦 Banque & IA plus simples** : connexion bancaire et création de tous les comptes depuis l'assistant de démarrage, modules bancaires vérifiés, modèles d'IA recommandés avec téléchargement intégré.
* **⚡ Cockpit prêt d'avance** : préparé en tâche de fond, il s'affiche d'un bloc.

> 📖 Pour l'historique complet et détaillé de toutes les versions antérieures, consultez le **[CHANGELOG.md](CHANGELOG.md)**.

---

# 🇺🇸 English

[![Version](https://img.shields.io/badge/version-1.22.0-blue.svg)](https://github.com/Aschefr/Sesterix/releases)
[![Publisher](https://img.shields.io/badge/publisher-Amify_Studio-purple.svg)](https://amify-studio.fr)
[![Tech](https://img.shields.io/badge/stack-FastAPI%20%7C%20Tauri%20%7C%20Ollama-orange.svg)](#)
[![Website](https://img.shields.io/badge/website-sesterix.amify--studio.fr-e7b24f.svg)](https://sesterix.amify-studio.fr/en/)

**Sesterix** is an ultra-private personal and organizational finance management solution, designed for those who demand total control over their data. Combining spreadsheet-like power with local AI intelligence, it transforms financial management into a smooth and secure experience.

🌐 **The Sesterix website: [sesterix.amify-studio.fr/en](https://sesterix.amify-studio.fr/en/)**, to discover the app through screenshots and videos, and install it.

![Cockpit](screenshots/01_cockpit.png)

> [!CAUTION]
> **Disclaimer**: The code's security has not undergone any independent audit. Use this application at your own risk and only in a secure local environment.

---

## 🌟 Why Sesterix?

*   **🔒 Absolute Privacy (Zero Cloud)**: Your financial data never leaves your machine. Everything is stored locally in a SQLite database.
*   **🤖 Local AI Assistant (Ollama)**: Chat with your finances in natural language. Smart categorization, trend forecasting, and tailored advice without compromising privacy.
*   **⚡ Extreme Performance**: Virtualized table rendering to handle tens of thousands of transactions seamlessly.
*   **🎯 Envelope Budgeting**: Intuitive visual envelopes for ongoing spending and savings goals.

---

## ✨ Key Features

### 🏗️ Simplified Setup (Setup Wizard)
From the very first launch, an **Initialization Assistant** guides you through configuring your accounts, preferences, and connecting your Ollama instance.

![Setup Wizard](screenshots/01_wizard_acceuil.png)

### 📈 Analytics & Daily Management
*   **Cockpit & Ledger**: the Cockpit sums up your cycle at a glance (remaining budget, spending pace, net worth, next period outlook) and **the point** says in two or three sentences what changes this period and what needs attention, with or without AI. The Ledger lists the operations to enter and reconcile.
*   **Virtualized History**: Manage thousands of transactions with perfect fluidity thanks to ultra-fast rendering.
*   **Smart Reconciliation**: A visual system to check your operations. Compare bank statements (before) and your clean accounting (after) at a glance.

| Transaction entry | History | Reconciliation |
| :---: | :---: | :---: |
| ![Transaction entry](screenshots/02_dashboard_saisie_operation.png) | ![Transaction history](screenshots/03_historique.png) | ![Dashboard with reconciliation](screenshots/02_dashboard_après_rapprochement.png) |

### 🎯 Budget & Envelopes
Suivez vos dépenses par catégories ou par projets avec un système d'enveloppes visuel. L'IA peut même vous suggérer des budgets basés sur vos habitudes.

| Vue Budget | Détail Budget | Suggestions IA |
| :---: | :---: | :---: |
| ![Vue Budget](screenshots/05_budgets.png) | ![Détail d'un budget](screenshots/05_budgets_detail.png) | ![Suggestions IA pour budgets](screenshots/05_budgets_suggestion_ia.png) |

### 🧭 Auto-Pilot & Bank Sync
*   **Automatic statements** from your bank (Woob, running locally), encrypted vault, guided connection right from the setup wizard.
*   **Auto-Pilot**: categorizes, reconciles, creates and maintains your recurrences; every decision is in a log and can be undone in one click, and **restore points** redo a badly handled statement.
*   **Recurrences**: schedule as a table or timeline, planned payments that follow price changes, "Remove from series" for an operation filed by mistake.

| Auto-Pilot journal | Recurrences timeline |
| :---: | :---: |
| ![Auto-Pilot journal](screenshots/13_autopilote_journal.png) | ![Recurrences timeline](screenshots/08_recurrences_chronogramme.png) |

### 🤖 Local AI Assistant
Interact with your personal financial assistant via Ollama. Thanks to RAG (Retrieval-Augmented Generation), the AI accesses your data to answer accurately. It can even propose **interactive action cards** directly in the chat.

![Chat IA](screenshots/07_chat_ia.png)

### 📊 Summary & PDF Export
Analyze your finances as **tables** (categories × months) or **charts** (spending breakdown, money in and out by month, balance over time compared with previous years, averages and pace), and generate **high-fidelity PDF reports**, perfect for rigorous bookkeeping or secure sharing.

| Tables | Charts | PDF Export |
| :---: | :---: | :---: |
| ![Summary tables](screenshots/04_synthèse.png) | ![Summary charts](screenshots/04_synthèse_graphiques.png) | ![PDF Export](screenshots/04_synthèse_export_pdf.png) |

### 🛠️ Administration & Customization
Take full control over your financial structure with flexible management tools.

| Accounts | Categories | Recurrences | Settings |
| :---: | :---: | :---: | :---: |
| ![Account Management](screenshots/10_comptes.png) | ![Category Management](screenshots/09_catégories.png) | ![Recurring operations](screenshots/08_recurrences.png) | ![Global Settings](screenshots/11_configuration.png) |

![Change Propagation](screenshots/08_recurrences_modification_propagé.png)

---

## 🏢 Organisation Mode (Associations / Works Councils)

Sesterix includes an **organization mode** designed for non-profits, sports clubs, works councils (CSE), and small organizations requiring multi-user access.

*   **👥 Multi-user without passwords**: Every member (treasurer, deputy, secretary…) selects their profile at launch.
*   **📋 Built-in audit trail**: Every transaction automatically logs who created it and who modified it last.
*   **🔑 License required**: Activating Organization Mode requires a valid license key.

> Organisation Mode is temporarily off sale, for an indefinite period. If you already have a license, enter your key in Configuration.

---

## 🚀 Installation

### 🖥️ Windows (Recommended)
Download the latest `.msi` installer from the [Releases](https://github.com/Aschefr/Sesterix/releases) page.

### 🐳 Docker
Ready-to-use image (amd64 and arm64), for example on Unraid or a NAS: `aschefr/sesterix:latest`, port `8434`, data in the `/app/data` volume. The former `aschefr/omnibank-local` image receives the same versions until the end of March 2027: to switch, replace the image name only, the volume and port stay the same.

From source:
```bash
docker-compose up -d --build
```
Access the interface at `http://localhost:8434`. The `docker-compose.yml` only listens on the local machine: to reach it from another device on your network (phone, other PC), start it with `SESTERIX_BIND_IP=0.0.0.0`.

> **Before opening access to other devices**: without a PIN, a profile is open to the whole network, and from outside you need an encrypted (`https://`) access. See [Docker server: what to know](docs/en/pages/16_PROFILE_SECURITY_PIN_AND_BACKUPS.md#-docker-server-what-to-know) (PIN, `SESTERIX_PASSWORD`, `SESTERIX_ALLOWED_HOSTS`, `PUID`/`PGID`).

---

## 🛠 Technical Stack

*   **Backend**: Python (FastAPI), SQLAlchemy, Pandas.
*   **Frontend**: React, TypeScript, Vite, Chart.js.
*   **Desktop**: Tauri (Rust Wrapper).
*   **AI**: Ollama (Text & Vision Support).

## 🆕 Recent Highlights (v1.4 to v1.12)

* **🧭 The Cockpit point**: two or three sentences about the pay period (money left per day, a yearly payment falling due, a price change, a late payment, the next period), with or without AI, and "Dig deeper with AI". It replaces the periodic reports in personal mode.
* **📊 Summary charts**: ranked bars or ring, money in and out of an account, balance over time compared with previous years, averages and pace; the Trends page is merged in, and the PDF export follows.
* **⏪ Reversible Auto-Pilot**: restore points with batch replay, ledger-style journal on desktop, "what followed" an undo, filings under a recurrence shown and undoable.
* **🔁 Reliable recurrences**: from the first month for fixed costs, filed only with the same merchant, planned payments that follow the new amount, "Start a new series" and "Remove from series".
* **👥 Several people, one server**: each device keeps its profile, with its PIN and unlocked session.
* **🏦 Simpler bank & AI setup**: bank connection and creation of all accounts from the setup wizard, verified bank modules, recommended AI models with built-in download.
* **⚡ A Cockpit ready in advance**: prepared in the background, it shows up all at once.

> 📖 For the full, detailed history of all previous releases, see the **[CHANGELOG.md](CHANGELOG.md)**.

### 🐍 Développement Local / Local Development

1. `python -m venv venv`
2. `.\venv\Scripts\activate`
3. `pip install -r requirements-dev.txt`
4. `uvicorn app.main:app --host 127.0.0.1 --port 8434 --reload`

#### React, TypeScript et Storybook

[Avancement de la migration / Migration progress](MIGRATION_PROGRESS.md)

Le sélecteur de langue et les vues Catégories, Historique, Comptes, Synchronisation bancaire, Assistant, Récurrences, Synthèse, Journal, Historique des opérations, Cockpit, Budgets, Configuration, Simulateur et Auto-Pilote utilisent des composants React et TypeScript dans `frontend/`. Le Journal et l’historique des opérations partagent les mêmes lignes React et le même défilement virtuel. Les réglages Auto-Pilote, le résumé des comptes dans la barre latérale et les pièces jointes des opérations ont également migré. Les écrans en cours de migration conservent des contrôleurs JavaScript. TanStack Router attribue une adresse à chaque vue, par exemple `/#/categories`. Vite produit le fichier local `static/js/react/sesterix.js`, livré avec les sources pour FastAPI, Docker, Tauri et Capacitor. Après une modification, inclure le bundle régénéré avec les sources.

The React components cover Categories, Action History, Accounts, bank connections, the chat composer and session list, recurrence tables and timelines, analytics filters, and the shared Journal and All Operations controls, virtualized transaction rows and filters. The sidebar balances, pay-period controls, operation attachments, and Auto-Pilot autonomy settings and mission summary also use React. React also renders the Cockpit forecast tracker, budget form, Settings tabs and themes, the Simulator and its scenario editor, and Auto-Pilot’s counters, rules, switches, audit journal, restore-point selector and review queue. Categories, Action History and Auto-Pilot share a mobile action menu. TanStack Router handles hash URLs for both React and vanilla JS screens. Opening the app without a route restores the profile’s saved view. Use Node.js 22.12+ and run `npm ci` from the repository root.

| Commande / Command | Usage |
| --- | --- |
| `npm run dev` | Rebuild the local bundle as you edit. Open the running FastAPI app on port 8434. |
| `npm run storybook` | Develop components with hot reload on port 6006. |
| `npm run build` | Type-check and regenerate the production bundle. |
| `npm run test:storybook` | Run the same Storybook interactions as the frontend CI job in Chromium. Install it with `npx playwright install chromium`, or set `PLAYWRIGHT_CHANNEL=msedge` to use installed Edge. |
| `npm run build-storybook` | Export the component stories to `storybook-static/`. |

## 📝 Licence / License

Ce projet est disponible en accès partagé (**Source-Available**) sous la licence propriétaire d'Amify Studio.

* **Usage Personnel / Personal Use** : Gratuit et autorisé pour un usage strictement individuel et privé. / Free and permitted for strictly individual and private use.
* **Usage Organisation / Organizational Use** : L'utilisation collective, par une association (Loi 1901, CSE) ou une entreprise (y compris l'activation du "Mode Organisation") requiert l'acquisition d'une clé de licence commerciale. / Any group, non-profit, or corporate use (including enabling "Organisation Mode") requires a commercial license key.
* **Détails / Details** : Voir le fichier [LICENSE](LICENSE) pour les termes complets. / See the [LICENSE](LICENSE) file for full terms.
