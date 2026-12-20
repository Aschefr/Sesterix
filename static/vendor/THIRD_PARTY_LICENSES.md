# Mentions Légales & Licences Tierces (Third-Party Licenses)

Ce répertoire `/static/vendor/` contient des dépendances logicielles et polices open-source tierces distribuées avec **OmniBank Local** pour permettre son fonctionnement 100% autonome et hors-ligne (Zero-Cloud).

Ces composants restent régis par leurs licences open-source respectives (permissives) détaillées ci-dessous.

---

## Répertoire des Dépendances

| Composant | Version | Auteur / Projet | Licence |
|---|---|---|---|
| **Inter (Font)** | 5.1.0 | Rasmus Andersson / The Inter Project Authors | SIL Open Font License 1.1 (OFL-1.1) |
| **Manrope (Font, ExtraBold)** | 4.505 | Mikhail Sharanda / The Manrope Project Authors | SIL Open Font License 1.1 (OFL-1.1) |
| **Chart.js** | 4.5.1 | Chart.js Contributors | MIT License |
| **Hammer.js** | 2.0.8 | Jorik Tangelder | MIT License |
| **chartjs-plugin-zoom** | 2.2.0 | chartjs-plugin-zoom Contributors | MIT License |
| **Marked.js** | 15.0.12 | Christopher Jeffrey | MIT License |
| **DOMPurify** | 3.5.1 | Cure53 & Dr.-Ing. Mario Heiderich | Apache License 2.0 / MPL 2.0 (Dual License) |
| **KaTeX** | 0.16.9 | Khan Academy and other contributors | MIT License |
| **Flag Icons** | 7.2.3 | Panayiotis Lipiridis (lipis) | MIT License |
| **Swagger UI** | 5.x | SmartBear Software | Apache License 2.0 |
| **Tesseract.js** (OCR des captures d'achats) | 7.0.0 | Jerome Wu, Guillermo Webster et contributeurs | Apache License 2.0 |
| **Tesseract.js-core** (moteur Tesseract OCR en WebAssembly) | 7.0.0 | Projet Tesseract OCR / Google, contributeurs | Apache License 2.0 |
| **Données de langue tessdata** (fra, eng, best_int) | 4.0.0 | Projet Tesseract OCR | Apache License 2.0 |
| **ReDoc** | 2.x | Redocly | MIT License |

---

## 1. MIT License

Applicable à : **Chart.js, Hammer.js, chartjs-plugin-zoom, Marked.js, KaTeX, Flag Icons, ReDoc**

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT, OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. SIL Open Font License (OFL-1.1)

Applicable à : **Inter Font**, **Manrope Font**

Copyright (c) 2016-2024 The Inter Project Authors (https://github.com/rsms/inter)
Copyright 2019 The Manrope Project Authors (https://github.com/googlefonts/manrope)

```text
This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://openfontlicense.org

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide development of collaborative font projects, to support the font creation efforts of academic and linguistic communities, and to provide a free and open framework in which fonts may be shared and improved in partnership with others.

The OFL allows the licensed fonts to be used, studied, modified and redistributed freely as long as they are not sold by themselves. The fonts, including any derivative works, can be bundled, embedded, redistributed and/or sold with any software provided that any reserved names are not used by derivative works. The fonts and derivatives, however, cannot be released under any other type of license. The requirement for fonts to remain under this license does not apply to any document created using the fonts or their derivatives.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining a copy of the Font Software, to use, study, copy, merge, embed, modify, redistribute, and sell modified and unmodified copies of the Font Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components, in Original or Modified Versions, may be sold by itself.
2) Original or Modified Versions of the Font Software may be bundled, redistributed and/or sold with any software, provided that each copy contains the above copyright notice and this license.
3) No Modified Version of the Font Software may use the Reserved Font Name(s) unless explicit written permission is granted by the corresponding Copyright Holder.
4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font Software shall not be used to promote, endorse or advertise any Modified Version.
5) The Font Software, modified or unmodified, in part or in whole, must be distributed entirely under this license.

TERMINATION & DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT.
```

---

## 3. Apache License 2.0

Applicable à : **DOMPurify**, **Tesseract.js**, **Tesseract.js-core**, **données de langue tessdata** (texte complet de la licence dans `tesseract/LICENSE.md` et `tesseract/core/LICENSE`)

Copyright (c) Cure53 and contributors (https://github.com/cure53/DOMPurify)

```text
Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```
