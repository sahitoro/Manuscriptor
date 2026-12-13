# 論文英語フレーズ集（コーパス集計済み）

索引 `7d74db468b99-20261211T101622Z`、20,444本・90,886,890語の本文から 2026-12-12 に集計。翻訳時の用例検索は不要。

## 読み方

- 数値は **重み付き100万語あたり出現数**（完全一致、大文字小文字無視）。
  重み: 欧米 1.5・日本 1.0・中国 0.3、2022-12より前 1.5・以後 0.6。
- 1行が1つの意味群。**比べてよいのは同じ行の中だけ**。行や群をまたいで頻度で選ばない（主張の強さ・意味が変わる）。
- ☆ = その群で最多（または最多の8割以上）。迷ったら☆から選ぶ。☆でなくても原文の意味に合うなら使ってよい。
- ⚠日本偏り×N = 日本単独の論文（796本）での頻度が欧米単独の論文（5,651本）の N 倍。和製英語的な言い回しの目印。避けられるなら避ける。
- 稀 = 0.3 未満。誤りとは限らないが、☆の候補を優先する。
- 数値は文の一部としての出現も含む（例: `using` は分詞構文以外も数える）。目安であって正誤判定ではない。

## 導入・位置づけ

**近年、〜が注目を集めている**
- have attracted much attention 4.2 ☆ ⚠日本偏り×6.8 · have attracted considerable attention 3.0 ⚠日本偏り×3.7 · have attracted significant attention 1.8 · have attracted great attention 1.6 · have received considerable attention 1.5 ⚠日本偏り×3.5 · have received much attention 1.3 ⚠日本偏り×4.3 · have attracted increasing attention 1.1 ⚠日本偏り×3.5 · have gained considerable attention 0.51 · have drawn considerable attention 0.43

**近年**
- recently 301.8 ☆ · in recent years 49.5 · in the past decade 4.5 · over the past decade 3.6 · in recent decades 3.4
- 注: 文頭の In recent years は多用すると単調。

**〜として有望／期待される**
- are expected to be 8.6 ☆ · are promising for 3.5 · are promising candidates for 2.6 · have great potential for 1.8 ⚠日本偏り×4.2 · hold promise for 0.99 · hold great promise for 0.78 · show great potential for 0.60

**〜は未解明である**
- remains unclear 3.7 ☆ · is still unclear 2.5 ⚠日本偏り×2.7 · remains elusive 2.2 · remain unclear 1.6 ⚠日本偏り×2.8 · is not fully understood 1.1 · remains largely unexplored 0.55 · is not yet fully understood 0.34 · remains poorly understood 0.32 · remains to be elucidated 0.23 稀 · has not been clarified 0.09 稀

**本研究では**
- in this work 136.6 ☆ · in this study 126.5 ☆ ⚠日本偏り×3.0 · here, we 75.0 · in this paper 40.6 · herein, we 28.1 ⚠日本偏り×2.5 · in the present study 22.5 ⚠日本偏り×4.1 · in the present work 19.2 · in this research 7.1

**本研究の目的は〜**
- we aim to 3.5 ☆ · the aim of this study 2.0 · the aim of this work 1.7 · the purpose of this study 0.85 ⚠日本偏り×2.8 · the purpose of this work 0.77 · the objective of this study 0.42 · the goal of this study 0.39

**〜は重要である（性質・事柄の評価）**
- is important 72.1 ☆ · is essential 33.7 · is crucial 31.1 · is critical 17.3 · is very important 9.0 · is of great importance 4.5 · is extremely important 1.9 · is of particular importance 1.2 · is of importance 1.2
- 注: 原文が「非常に重要」でも very を足す必要はない。is crucial / is essential は強めの評価。

**〜において重要な役割を果たす／持つ**
- play an important role in 14.2 ☆ · plays an important role in 13.0 ☆ · plays a crucial role in 5.8 · play a crucial role in 5.6 · play a key role in 5.3 · plays a key role in 5.2 · plays a significant role in 3.2 · plays a critical role in 2.8 · plays a vital role in 2.2 · plays an essential role in 1.4 ⚠日本偏り×3.3 · has an important role in 0.55
- 注: 「役割を持つ」を has a role と訳さない。研究そのものの寄与なら下の『理解に貢献する』を使う。

**本研究は〜の理解に貢献する／理解を進める**
- sheds light on 1.4 ☆ · provides insight into 1.2 ☆ · provides insights into 0.71 · provides new insights into 0.54 · offers insight into 0.15 稀 · contributes to the understanding of 0.10 稀 · contributes to a better understanding of 0.10 稀 · improves our understanding of 0.07 稀 · advances our understanding of 0.07 稀 · deepens our understanding of 0.05 稀 · deepens the understanding of 0.04 稀 · advances the understanding of 0.02 稀
- ［将来の応用・研究への道を開く］ paves the way for 3.2 ☆ · provides a basis for 0.45 · lays the foundation for 0.43 · opens up new possibilities for 0.30 稀 · opens a new avenue for 0.28 稀
- 注: 研究の主語には『役割を果たす』より、この群の動詞を当てると自然。

**AとBの関係**
- ［一般的な関係］ relationship between 48.4 ☆ · relation between 12.7 · connection between 7.1 · link between 5.6
- ［相互作用・結合（物理的な結び付き）］ interaction between 101.2 ☆ · coupling between 41.6 · interplay between 12.7
- ［統計的・定量的な相関］ correlation between 36.1 ☆
- 注: 原文の『関係』がどの意味かで群を選ぶ。

**〜に着目する**
- focusing on 15.8 ☆ · we focus on 13.4 ☆ · we focused on 6.1 ⚠日本偏り×4.8 · with a focus on 2.2 · pay attention to 0.79 ⚠日本偏り×3.2 · we focus here on 0.48 · paid attention to 0.40 · we pay attention to 0.07 稀 · we paid attention to 0.06 稀

**〜の観点から**
- in terms of 137.4 ☆ · from the perspective of 3.8 · from the point of view of 2.9 · from the viewpoint of 2.8 ⚠日本偏り×27.7 · from the standpoint of 0.62

**〜に関して／ついて**
- with respect to 153.5 ☆ · regarding 76.1 · concerning 34.6 · with regard to 14.8 · in regard to 2.5

## 実験・方法

**ナノ結晶を作製した**
- ncs were synthesized 1.8 ☆ · nanocrystals were synthesized 1.4 · ncs were prepared 0.86 · nanocrystals were prepared 0.68 · nanocrystals were fabricated 0.19 稀

**薄膜を作製した**
- films were deposited 6.3 ☆ · films were prepared 5.8 ☆ · films were fabricated 2.5 · films were grown 2.2 · films were spin-coated 0.47 · films were spin coated 0.10 稀
- 注: 成膜法がわかるなら deposited / spin-coated / grown を使い分ける。

**単結晶を作製した**
- crystals were obtained 2.8 ☆ ⚠日本偏り×3.2 · crystals were grown 2.0 · single crystals were grown 0.74 · single crystals were synthesized 0.36 · single crystals were prepared 0.22 稀

**素子を作製した**
- devices were fabricated 5.4 ☆ · devices were prepared 0.71 · devices were made 0.25 稀

**化合物・試料を合成した**
- were prepared 149.4 ☆ · was prepared 94.7 · were synthesized 89.1 · was synthesized 47.6
- 注: 単数/複数は主語に合わせる。

**スペクトルを測定した**
- spectra were recorded 62.1 ☆ · spectra were measured 24.8 ⚠日本偏り×3.2 · spectra were obtained 17.8 · spectra were collected 13.9 · spectra were acquired 9.7 · spectra were taken 3.6

**XRDパターンを測定した**
- patterns were recorded 4.5 ☆ · patterns were collected 3.1 · patterns were obtained 2.7 ⚠日本偏り×2.7 · patterns were measured 1.8 ⚠日本偏り×4.3 · patterns were acquired 0.60

**測定を行った**
- measurements were performed 57.3 ☆ · measurements were carried out 28.0 · measurements were conducted 11.2 · measurements were taken 5.0 · measurements were made 4.7

**計算を行った**
- calculations were performed 23.5 ☆ · calculations were carried out 7.5 · calculations were done 1.5 · calculations were conducted 1.4 ⚠日本偏り×5.7

**〜で評価した（キャラクタリゼーション）**
- were characterized by 26.7 ☆ · were investigated by 14.7 · were analyzed by 13.4 · was characterized by 13.1 · were evaluated by 6.3 · were examined by 5.7

**〜を調べた（研究対象として）**
- ［能動 (we)］ we investigated 26.9 ☆ ⚠日本偏り×2.9 · we studied 13.3 · we examined 12.1 ⚠日本偏り×4.7 · we evaluated 8.3 ⚠日本偏り×2.8 · we explored 6.0
- ［受動］ was investigated 54.8 ☆ · was studied 41.7 · was evaluated 40.5 · was examined 20.2 · was explored 6.4

**〜を用いて**
- using 2550.0 ☆ · by using 232.4 · employing 73.4 · by means of 62.8 · utilizing 54.4 · with the use of 16.1 · by the use of 8.8
- 注: using で足りる。by using は冗長になりやすい。

**室温で**
- at room temperature 288.1 ☆ · at rt 25.8 · at ambient temperature 13.6

**大気下で**
- in air 67.4 ☆ · under ambient conditions 21.0 · under air 7.6 · in ambient air 5.6 · under ambient atmosphere 1.0 ⚠日本偏り×6.7

**〜の温度依存性**
- temperature-dependent 33.6 ☆ · temperature dependence of 22.6 · temperature-dependence of 0.88 · temperature dependency of 0.33

**Xを変化させて／Xの関数として**
- as a function of 143.9 ☆ · by changing 38.1 · by varying 34.6 · by tuning 13.9

**測定した（一人称か受動か）**
- were measured 134.7 ☆ · was measured 122.0 ☆ · we measured 21.6 ⚠日本偏り×2.9
- 注: 方法の節は受動態が多数派。投稿誌や原稿全体の態に合わせる。

## 結果の記述

**図1に示すように／図1は〜を示す**
- as shown in fig 91.8 ☆ ⚠日本偏り×3.7 · as shown in figure 23.3 ⚠日本偏り×3.5 · as illustrated in figure 1.2 · as seen in figure 1.0 ⚠日本偏り×2.9 · as can be seen in figure 0.92 · as depicted in figure 0.88 ⚠日本偏り×4.3 · as can be seen from figure 0.31
- ［図が主語（図番号を除いて集計）］ figure shows 74.2 ☆ · figure presents 5.4 ⚠日本偏り×2.7 · figure illustrates 4.1 · figure displays 3.8 · figure depicts 2.2
- ［結果が主語の受動］ are shown in figure 10.4 ☆ · is shown in figure 8.1 · are summarized in table 7.1 ⚠日本偏り×4.7 · are presented in figure 1.9 · are displayed in figure 0.68 · are depicted in figure 0.49 · are plotted in figure 0.33
- 注: Fig. / Figure の表記は投稿誌の規定に従う。OA本文は図番号が抜けているため番号なしで集計。

**〜 nm にピークを示す**
- peak at 136.6 ☆ · peak centered at 6.4 · peaking at 6.2 · peak located at 4.2 · peak observed at 2.7 ⚠日本偏り×2.6 · peak centred at 1.2 · peak positioned at 0.33

**〜が観測された**
- was observed 266.0 ☆ · were observed 115.4 · appeared 61.6 · was detected 36.6 · were detected 24.9 · was seen 9.4

**Xの増加に伴い**
- with increasing 137.6 ☆ · with the increase of 24.9 · with an increase in 23.7 ⚠日本偏り×2.7 · with the increase in 18.7 · upon increasing 8.7 · as the temperature increases 4.5 · as the temperature increased 1.6
- 注: with the increase of は日本の論文に偏りやすい。

**強度が増加した**
- ［自動詞（自然に増えた）］ intensity increases 6.7 ☆ · intensity increased 4.1 ⚠日本偏り×5.0 · intensity increasing 0.25 稀
- ［他動詞の受動（操作で増やした・増強された）］ intensity was increased 0.52 ☆ · intensity was enhanced 0.41 · intensity is enhanced 0.33
- 注: 操作の結果か単なる変化かで群を選ぶ。

**強度が減少した**
- ［自動詞］ intensity decreases 4.9 ☆ · intensity decreased 3.2 ⚠日本偏り×4.8 · intensity decreasing 0.09 稀
- ［受動］ intensity is reduced 0.47 ☆ · intensity was reduced 0.29 稀 · intensity was decreased 0.25 稀 · intensity was suppressed 0.07 稀

**〜倍になった**
- ［最終値が元の N 倍］ by a factor of 18.9 ☆ · fold increase 11.3 · doubled 7.9 · twice as 4.9 · fold enhancement 4.8
- ［曖昧（増分か最終値か割れる）］ times higher than 21.1 ☆ · times larger than 8.1 ⚠日本偏り×3.8
- 注: 『2倍になった』は doubled / increased by a factor of 2。times higher than は増分と最終値で解釈が割れるので避ける。

**〜とよく一致する**
- ［数値の一致］ in good agreement with 43.2 ☆ · is in agreement with 19.5 · are in agreement with 9.3 · agrees well with 8.3 · coincides with 7.8 · in excellent agreement with 6.9 · agree well with 5.8 · matches well with 3.5
- ［解釈・傾向との整合］ consistent with 197.1 ☆ · in accordance with 36.9 · in line with 27.4

**〜と比較して**
- compared to 544.0 ☆ · compared with 196.5 · relative to 86.1 · as compared to 74.3 · in comparison to 53.1 · in comparison with 43.1 · as compared with 14.5

**〜と同程度**
- similar to 215.8 ☆ · comparable to 64.0 · comparable with 14.9 · almost the same as 2.8 ⚠日本偏り×26.0 · of the same order as 0.42 · on the same order as 0.15 稀

**顕著に（変化の程度）**
- significantly 375.7 ☆ · greatly 68.4 · considerably 48.2 · remarkably 44.9 · substantially 42.1 · dramatically 36.3 · drastically 26.2 · markedly 18.2
- 注: significantly は統計的有意と読まれうる。検定していなければ substantially / markedly を検討。

**〜に依存する**
- depends on 102.1 ☆ · depend on 53.8 · is dependent on 13.0 · strongly depends on 7.7 · are dependent on 4.5 · depends strongly on 3.5 · is dependent upon 0.91

**〜に影響を与える**
- affects 54.8 ☆ · influences 32.9 · impacts 16.9 · has a significant effect on 1.8 · has a significant impact on 1.5 · has an impact on 1.1 · has an effect on 1.0 · has an influence on 0.80

**〜を可能にする**
- allows 196.9 ☆ · enables 85.3 · facilitates 33.0 · allows us to 22.9 · permits 11.7 · makes it possible to 7.5 · enables us to 4.9

**安定性が向上した**
- higher stability 6.0 ☆ · better stability 4.7 · improved stability 4.4 · enhanced stability 4.2 · increased stability 2.3

## 解釈・考察

**〜を示す／示唆する（強さ別）**
- ［強: 証明・確認］ demonstrates that 27.3 ☆ · confirms that 21.8 · proves that 7.2 · establishes that 0.75
- ［中: 示す］ indicates that 134.3 ☆ · shows that 129.2 ☆ · reveals that 32.6
- ［弱: 示唆］ suggests that 96.9 ☆ · implies that 32.9 · points to 9.0
- 注: 原文の強さの群から出ない。頻度で群をまたがない。

**〜と考えられる**
- is likely 40.6 ☆ · we believe that 23.4 · is probably 17.5 · is considered to be 9.5 ⚠日本偏り×3.6 · it is believed that 5.8 · is believed to be 4.1 · is thought to be 3.6 ⚠日本偏り×3.9 · we consider that 2.9 ⚠日本偏り×5.7 · is presumably 2.8 · it is considered that 1.5 ⚠日本偏り×25.8 · it is thought that 1.4
- 注: It is considered that は日本の論文に偏る。is likely / may で十分なことが多い。

**〜に起因する（原因）**
- ［解釈としての帰属］ can be attributed to 64.4 ☆ · is attributed to 61.3 ☆ · are attributed to 18.7 · can be ascribed to 14.1 · is ascribed to 12.1
- ［由来・発生源］ results from 42.9 ☆ · originates from 28.1 · arises from 24.1 · stems from 9.0
- ［直接の原因］ is due to 95.4 ☆ · is caused by 20.6 · is owing to 0.98 ⚠日本偏り×5.7

**（ピークを）〜に帰属する**
- corresponds to 129.2 ☆ · correspond to 79.5 · is attributed to 61.3 · can be assigned to 17.3 · is assigned to 14.0 · are assigned to 11.6

**〜であることがわかった**
- was found to be 64.7 ☆ · it was found that 51.5 · we found that 44.3 · were found to be 33.8 · it is found that 13.3 ⚠日本偏り×2.7 · turned out to be 5.4 · it was revealed that 2.8 ⚠日本偏り×2.8

**〜を明らかにした**
- we demonstrated 18.4 ☆ · we showed 9.7 · we identified 5.5 · we revealed 1.2 ⚠日本偏り×11.7 · we elucidated 0.37 ⚠日本偏り×9.1 · we uncovered 0.23 稀 · we clarified 0.21 ⚠日本偏り×36.5 稀
- ［受動］ was demonstrated 34.4 ☆ · was identified 12.3 · was revealed 7.6 · was elucidated 1.7 ⚠日本偏り×3.4 · was clarified 0.54 ⚠日本偏り×12.8
- 注: clarify は『曖昧さを解く』意味が強く、『未知を明らかにする』なら reveal / elucidate。

**〜の可能性がある**
- could be 427.7 ☆ · may be 255.1 · might be 79.0 · potentially 73.4 · it is possible that 9.0 · is possibly 4.6

**〜で説明できる**
- can be explained by 30.3 ☆ · accounts for 16.7 · is explained by 6.2 · can be understood by 2.9 · can be rationalized by 1.8 · can be understood in terms of 1.2 · can be accounted for by 0.95

**〜を支配する／決める**
- is determined by 27.1 ☆ · is dominated by 17.8 · is controlled by 8.9 · is governed by 8.6 · is dictated by 2.2

**結果は〜を示す（時制）**
- results show 42.4 ☆ · results indicate 38.9 ☆ ⚠日本偏り×3.8 · results showed 31.7 · results suggest 28.2 ⚠日本偏り×3.1 · results demonstrate 17.6 · results indicated 15.2 ⚠日本偏り×3.3 · results demonstrated 8.1 · results suggested 5.3 ⚠日本偏り×5.9
- 注: 一般的に成り立つ結論は現在形、個別の観察は過去形が多い。

## 接続・談話

**さらに／加えて（文頭）**
- moreover, 345.2 ☆ · in addition, 332.3 ☆ · furthermore, 320.2 ☆ · additionally, 139.8 · besides, 43.7 · what is more, 1.6

**したがって（文頭）**
- therefore, 502.3 ☆ · thus, 374.3 · hence, 132.4 · as a result, 94.1 · consequently, 89.9 · accordingly, 40.0 · as a consequence, 18.6

**一方／対照的に**
- ［対比］ whereas 253.6 ☆ · on the other hand, 182.9 · in contrast, 114.9 · by contrast, 14.5 ⚠日本偏り×2.6
- ［反論（前の主張を否定）］ on the contrary, 24.2 ☆
- 注: on the contrary は前文を否定するときだけ。単なる対比には使わない。

**すなわち**
- i.e. 400.0 ☆ · that is, 57.2 · namely, 33.7 · in other words, 26.7

**例えば**
- for example, 242.3 ☆ · e.g., 212.6 ☆ · for instance, 90.9

**〜にもかかわらず**
- although 342.5 ☆ · despite 143.1 · even though 46.5 · in spite of 14.6
- ［文頭の逆接］ however, 1069.3 ☆ · nevertheless, 88.0 · nonetheless, 19.8

**まとめると／結論として**
- in summary, 55.7 ☆ · overall, 39.2 · in conclusion, 32.8 · taken together, 8.8 · in short, 6.2 · to summarize, 4.0 · to conclude, 3.7

**一般に**
- in general, 64.6 ☆ · generally, 40.0 · typically, 25.7 · usually, 10.8

**〜のため（理由）**
- due to 1430.4 ☆ · because of 265.2 · owing to 128.6 ⚠日本偏り×3.8 · as a result of 67.3 · thanks to 32.7 · on account of 4.7
- 注: thanks to は好ましい結果のときだけ。
