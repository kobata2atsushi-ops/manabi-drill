# まなびドリル — 問題追加・運用ガイド（エージェント／編集者向け）

このリポジトリは GitHub Pages（`main` ブランチのルート `/`）で公開されている静的学習アプリです。  
新しいテストプリントの写真やテキストを受け取ったら、以下のルールと手順に沿って問題セットを追加し、`main` へプッシュして公開を更新します。

---

## 1. ファイル構成
- `data/manifest.json` — カテゴリ一覧（`categories`）と問題セット一覧（`sets`）の定義
- `data/sets/<set-id>.json` — 各テスト回・単元の問題データ本体
- `index.html` / `styles.css` / `app.js` — アプリ本体（データ駆動で自動描画）

---

## 2. 問題セット JSON フォーマット

### `data/manifest.json` への追加
新しい教科・カテゴリを増やす場合は `categories` に追加し、`sets` に問題セットを1件追記します。

```json
{
  "id": "kanji-13-moai",
  "categoryId": "kanji",
  "title": "第13回漢字テスト",
  "subtitle": "単元名（全20問）",
  "questionCount": 20,
  "dataFile": "./data/sets/kanji-13-moai.json",
  "tags": ["国語", "漢字の読み"]
}
```

> 推奨カテゴリカラー例：
> - 国語（漢字）: `accent: "#C84B31"`, `accentSoft: "#FDF1EE"`
> - 英語: `accent: "#2B5B84"`, `accentSoft: "#EEF4FA"`
> - 数学: `accent: "#2D6A4F"`, `accentSoft: "#EDF6F1"`
> - 社会: `accent: "#B57614"`, `accentSoft: "#FEF6E6"`
> - 理科: `accent: "#1F7A7A"`, `accentSoft: "#ECF7F7"`

### `data/sets/<set-id>.json` の構造（漢字の読みテスト）
```json
{
  "id": "kanji-13-moai",
  "categoryId": "kanji",
  "title": "第13回漢字テスト",
  "subtitle": "単元名",
  "instruction": "太字（色つき）の部分の読み方を答えよう",
  "type": "kanji-reading",
  "questions": [
    {
      "id": "k13-01",
      "number": 1,
      "promptBefore": "委員会に",
      "target": "諮",
      "promptAfter": "る。",
      "okurigana": "る",
      "answer": "はか",
      "choices": ["はか", "かた", "と", "まつ"],
      "kanji": "諮",
      "strokes": "16画",
      "radical": "言",
      "readings": "シ・はかる",
      "compounds": ["諮問", "委員会に諮る"],
      "meaning": "意見を聞いて相談すること。会議などにかけて意見を問うこと。"
    }
  ]
}
```

### 問題作成時の品質ルール
1. **写真の精密確認**：縦向き・横向きが回転している写真は正立に回転し、必要に応じて分割拡大して「太字の範囲」「ふりがな」「画数・部首・熟語」を1文字も誤読しないように確認する。
2. **一意な ID**：`id` は全セットを通じて重複しないこと（例：`k11-01`, `k12-01`, `eng-u1-01`）。
3. **送り仮名ヒント (`okurigana`)**：出題対象（`target`）の直後に送り仮名がある動詞・形容詞（例：`諮`＋`る`、`凝`＋`らす`、`溶`＋`ける`、`飢`＋`える`）には必ず `okurigana` を設定する（入力テストで送り仮名ごと入力した際、不正解にせずヒントを出せる）。
4. **4択 (`choices`)**：必ず正解1つ＋紛らわしい誤答3つの **計4件（重複なし）** を用意する。
5. **意味 (`meaning`) と漢字情報**：中高生が読んですぐ分かる簡潔な言葉の意味、およびプリント記載の画数・部首・音訓・熟語を収録する。
6. **プリントの誤植など**：上欄の見出し漢字と例文が食い違う場合は、例文に合わせて収録し `note` フィールドに注記を入れてユーザーにも報告する。
7. **複数正解の許容**：別解がある問題（英単語や社会・理科など）では任意フィールド `acceptedAnswers: [...]` を併用できる。

---

## 3. 追加後の検証・公開手順

1. **JSON 検証コマンド**（全セットの件数・ID重複・4択整合性をチェック）
```bash
python3 -c "
import json
m = json.load(open('data/manifest.json'))
ids = set()
for meta in m['sets']:
    s = json.load(open(meta['dataFile'].lstrip('./')))
    assert len(s['questions']) == meta['questionCount'], f'count mismatch: {meta[\"id\"]}'
    for i, q in enumerate(s['questions'], 1):
        assert q['id'] not in ids, f'duplicate id {q[\"id\"]}'
        ids.add(q['id'])
        assert q['number'] == i, f'number mismatch in {q[\"id\"]}'
        assert q['answer'] in q['choices'], f'missing answer in {q[\"id\"]}'
        assert len(set(q['choices'])) == 4, f'choices not 4 unique in {q[\"id\"]}'
print(f'OK: {len(m[\"sets\"])} sets, {len(ids)} questions validated')
"
```
2. `README.md` の「収録中の問題セット」も更新する。
3. コミットして `main` ブランチへプッシュする（GitHub Pages が自動ビルド＆デプロイされる）。
4. `gh run list` / `gh run watch` で `pages-build-deployment` の成功を確認してからユーザーへ報告する。
