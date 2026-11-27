import { router, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { Icon } from '@/components/icon';
import { Fragment, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { useAnimatedRef } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { announce } from '@/a11y/accessibility';
import { confirmDeleteCategory } from '@/actions/delete-actions';
import { documentQuickActions } from '@/actions/quick-actions';
import { ActionSheet, type SheetAction } from '@/components/action-sheet';
import { Chip, ChipGroup } from '@/components/chip';
import { DocumentTile, DocumentTileFace } from '@/components/document-tile';
import { FOLDER_ROW_INSET, FolderRow } from '@/components/folder-row';
import { useIconRow } from '@/components/icon-row';
import { PrimaryButton } from '@/components/primary-button';
import { QuickActionMenu, type QuickMenuTarget } from '@/components/quick-action-menu';
import { RoundIconButton } from '@/components/round-icon-button';
import { SearchBar } from '@/components/search-bar';
import { Segmented } from '@/components/segmented';
import { SectionHeader } from '@/components/section-header';
import { SortableTileGrid } from '@/components/sortable-tile-grid';
import { NoBreakText } from '@/components/tile-title';
import { Text } from '@/components/text';
import { TileGrid, TileScrollView } from '@/components/tile-grid';
import { WhiteCard } from '@/components/white-card';
import { type Palette, Spacing, tintedShadow, floatingBarBottom, FLOATING_BAR_ROOM } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { isOtherCategory } from '@/db/categories';
import { saveDocumentOrder } from '@/db/documents';
import type { Category, DocumentListItem } from '@/db/types';
import { useDocumentSelection } from '@/hooks/use-document-selection';
import { useI18n } from '@/i18n';
import { searchDocuments } from '@/search/search-documents';
import { TAX_CATEGORY_KEY } from '@/send/tax-package';
import { getFolderView, saveFolderView, type FolderView } from '@/settings/folder-view';
import { categoryShadowRgb, categoryTint, readableGradient } from '@/utils/colors';
import { folderRowSubtitle, groupByMonth, newItemLabel } from '@/utils/folder';
import { whenBelowLimit } from '@/settings/free-limit';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { useAndroidBack } from '@/hooks/use-android-back';

type Props = {
  category: Category;
  documents: DocumentListItem[];
};

const documentHref = (document: DocumentListItem): Href => ({
  pathname: '/(tabs)/(archive)/document/[id]',
  params: { id: String(document.id) },
});

// A folder (docs/design/Archivio.dc.html): round buttons and inactive chips on the category tint,
// title and "12 documenti · 1 da pagare", chips "Tutte" + one per Tipo in the folder (they wrap),
// documents by month in white cards, the dashed "Nuovo…" tile. "Elenco / Griglia" (remembered)
// switches to our tile grid: covers, long press for the quick menu, drag to reorder. "…" opens the sheet with Modifica /
// Cancella categoria; the search button filters this folder.
// Our extras in the same sheet: "Invia al commercialista" (Spese 730, also a button under the title), "Seleziona e invia"
// (several documents in one PDF) and "Riordina" (the tile grid with drag and drop, which sets the
// manual order used inside each month). Long press on a row: the quick-action menu.
export function FolderScreen({ category, documents }: Props) {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const iconRow = useIconRow(); // large text: the rows' squares go above, the separators start at the edge
  const selection = useDocumentSelection();
  const [type, setType] = useState<string | null>(null); // the active chip; null = "Tutte"
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [menu, setMenu] = useState<QuickMenuTarget | null>(null);
  const [view, setView] = useState<FolderView>(getFolderView); // Elenco / Griglia, remembered

  function changeView(next: FolderView) {
    setView(next);
    saveFolderView(next);
  }

  const { tint, onTint, dashed } = categoryTint(category.colors, theme);
  // Chips and buttons have white text: the category gradient darkened until it reads (WCAG AA)
  const gradient = readableGradient([category.colors.top, category.colors.bottom]);
  const due = documents.filter((d) => d.paymentStatus === 'due').length;
  const subtitle = [t('common.documents', { count: documents.length }), due > 0 ? t('folderScreen.toPay', { count: due }) : null]
    .filter(Boolean)
    .join(' · ');

  // Chips: the Tipo values present in the folder, in the order they first appear
  const types: string[] = [];
  for (const document of documents) {
    const value = document.docType?.trim();
    if (value && !types.some((v) => v.toLowerCase() === value.toLowerCase())) types.push(value);
  }
  const activeType = type && types.some((v) => v.toLowerCase() === type.toLowerCase()) ? type : null;

  let shown = activeType
    ? documents.filter((d) => d.docType?.trim().toLowerCase() === activeType.toLowerCase())
    : documents;
  if (searchOpen && query.trim()) {
    const results = searchDocuments(shown, query);
    const ids = new Set([...results.documents, ...results.inNotes].map((hit) => hit.document.id));
    shown = shown.filter((d) => ids.has(d.id));
  }
  const filtered = activeType !== null || (searchOpen && query.trim().length > 0);
  const months = groupByMonth(shown);
  const selectedIds = documents.filter((d) => selection.selected.has(d.id)).map((d) => d.id);
  const searching = searchOpen && query.trim().length > 0;

  // VoiceOver: how many documents a Tipo chip or the search leaves, once the typing settles
  useEffect(() => {
    if (!filtered) return;
    const timer = setTimeout(() => announce(t('common.documents', { count: shown.length })), 600);
    return () => clearTimeout(timer);
  }, [filtered, activeType, searching, query, shown.length, t]);

  // A tile read as one: "Bolletta luce, Scade il 14 nov, Da pagare"
  const tileLabel = (document: DocumentListItem) =>
    [
      document.title,
      folderRowSubtitle(document),
      document.paymentStatus === 'due' ? t('folderRow.due') : document.paymentStatus === 'paid' ? t('folderRow.paid') : null,
    ]
      .filter(Boolean)
      .join(', ');

  // "Seleziona e invia" and "Riordina" on / off, said to VoiceOver
  function startSelecting() {
    selection.start();
    announce(t('a11y.browse.selecting'));
  }

  function startReordering() {
    setReordering(true);
    announce(t('a11y.browse.reorderOn'));
  }

  function endMode() {
    if (reordering) {
      setReordering(false);
      announce(t('a11y.browse.reorderOff'));
    } else {
      selection.cancel();
      announce(t('a11y.browse.selectionOff'));
    }
  }
  // Android back ends the reorder mode first, like Fine (the selection handles its own)
  useAndroidBack(reordering, () => {
    endMode();
    return true;
  });

  async function saveOrder(items: DocumentListItem[]) {
    try {
      await saveDocumentOrder(
        db,
        'category',
        items.map((d) => d.id),
      );
    } catch (error) {
      Alert.alert(t('folderScreen.alerts.orderNotSaved'), error instanceof Error ? error.message : String(error));
    }
  }

  function sendTogether() {
    router.push({ pathname: '/send', params: { ids: selectedIds.join(','), label: category.name } });
    selection.cancel();
  }

  const addDocument = () =>
    whenBelowLimit(() => router.push({ pathname: '/new-document', params: { categoryId: String(category.id) } }));

  // Spese 730 (by its built-in key, so a rename doesn't matter): every document, divided by year
  const isTaxFolder = category.builtinKey === TAX_CATEGORY_KEY;
  const openTaxPackage = () =>
    router.push({ pathname: '/tax-package', params: { categoryId: String(category.id) } });

  const sheetActions: SheetAction[] = [
    {
      key: 'edit',
      label: t('folderScreen.actions.editCategory'),
      symbol: 'pencil',
      onPress: () => router.push({ pathname: '/category-form', params: { id: String(category.id) } }),
    },
    ...(isTaxFolder
      ? [
          {
            key: 'tax',
            label: t('folderScreen.actions.sendToAccountant'),
            symbol: 'paperplane' as const,
            onPress: openTaxPackage,
          },
        ]
      : []),
    ...(documents.some((d) => d.imageCount > 0)
      ? [{ key: 'select', label: t('folderScreen.actions.selectAndSend'), symbol: 'checkmark.circle' as const, onPress: startSelecting }]
      : []),
    ...(documents.length > 1
      ? [
          {
            key: 'reorder',
            label: t('folderScreen.actions.reorder'),
            symbol: 'arrow.up.arrow.down' as const,
            onPress: startReordering,
          },
        ]
      : []),
    ...(isOtherCategory(category)
      ? []
      : [
          {
            key: 'delete',
            label: t('folderScreen.actions.deleteCategory'),
            symbol: 'trash' as const,
            destructive: true,
            onPress: () => confirmDeleteCategory(category),
          },
        ]),
  ];

  return (
    <GestureHandlerRootView style={styles.flex}>
      <TileScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[styles.page, { paddingTop: insets.top + 8, paddingBottom: Spacing.belowContent + (selection.selecting ? FLOATING_BAR_ROOM : 0) }]}>
        <View style={styles.header}>
          <RoundIconButton
            symbol="chevron.left"
            accessibilityLabel={t('common.back')}
            background={tint}
            color={theme.text}
            onPress={() => router.back()}
          />
          {selection.selecting || reordering ? (
            <Pressable
              onPress={endMode}
              accessibilityRole="button"
              style={[styles.done, { backgroundColor: tint }]}>
              <Text style={[styles.doneText, { color: onTint }]}>{reordering ? t('common.done') : t('common.cancel')}</Text>
            </Pressable>
          ) : (
            <View style={styles.headerRight}>
              <RoundIconButton
                symbol="ellipsis"
                accessibilityLabel={t('folderScreen.moreLabel', { name: category.name })}
                background={tint}
                color={theme.text}
                onPress={() => setSheetOpen(true)}
              />
              <RoundIconButton
                symbol="magnifyingglass"
                accessibilityLabel={t('folderScreen.searchIn', { name: category.name })}
                expanded={searchOpen}
                background={tint}
                color={theme.text}
                onPress={() => {
                  setSearchOpen((open) => !open);
                  setQuery('');
                }}
              />
            </View>
          )}
        </View>

        <NoBreakText style={styles.title} accessibilityRole="header">
          {category.name}
        </NoBreakText>
        <Text style={styles.subtitle}>{subtitle}</Text>

        {isTaxFolder && !reordering && !selection.selecting && (
          <PrimaryButton
            label={t('folderScreen.actions.sendToAccountant')}
            symbol="paperplane.fill"
            gradient={gradient}
            shadow={tintedShadow(categoryShadowRgb(category.colors))}
            disabled={documents.length === 0}
            onPress={openTaxPackage}
            style={styles.taxButton}
          />
        )}

        {!reordering && (
          <View style={styles.viewSwitch}>
            <Segmented
              accessibilityLabel={t('a11y.segmented.layout')}
              values={[t('folderScreen.viewList'), t('folderScreen.viewGrid')]}
              selectedIndex={view === 'list' ? 0 : 1}
              onChange={(index) => changeView(index === 0 ? 'list' : 'grid')}
              tint={tint}
              activeColor={onTint}
            />
          </View>
        )}

        {searchOpen && !reordering && (
          <View style={styles.search}>
            <SearchBar value={query} onChangeText={setQuery} placeholder={t('folderScreen.searchIn', { name: category.name })} />
          </View>
        )}

        {reordering ? (
          <>
            <Text style={styles.hint}>{t('folderScreen.reorderHint')}</Text>
            <View style={styles.grid}>
              <SortableTileGrid
                items={documents}
                keyFor={(document) => document.id}
                labelFor={tileLabel}
                renderTile={(document) => <DocumentTileFace document={document} />}
                onOpen={() => undefined}
                onReorder={saveOrder}
                scrollableRef={scrollRef}
                reordering
              />
            </View>
          </>
        ) : (
          <>
            <View style={styles.chips}>
              <ChipGroup>
                <Chip
                  label={t('folderScreen.allTypes')}
                  selected={activeType === null}
                  onPress={() => setType(null)}
                  gradient={gradient}
                  tint={tint}
                />
                {types.map((value) => (
                  <Chip
                    key={value}
                    label={value}
                    selected={activeType?.toLowerCase() === value.toLowerCase()}
                    onPress={() => setType(value)}
                    gradient={gradient}
                    tint={tint}
                  />
                ))}
              </ChipGroup>
            </View>

            {view === 'grid' ? (
              <View style={styles.grid}>
                {selection.selecting || filtered ? (
                  // Ticking documents, or a filtered folder: fixed tiles (the order is set on the whole folder)
                  <TileGrid
                    items={shown}
                    keyFor={(document) => document.id}
                    renderTile={(document, size) => (
                      <DocumentTile
                        document={document}
                        size={size}
                        href={documentHref(document)}
                        selection={
                          selection.selecting
                            ? {
                                selected: selection.selected.has(document.id),
                                disabled: document.imageCount === 0,
                                onToggle: () => selection.toggle(document.id),
                              }
                            : undefined
                        }
                      />
                    )}
                  />
                ) : (
                  <SortableTileGrid
                    items={documents}
                    keyFor={(document) => document.id}
                    labelFor={tileLabel}
                    renderTile={(document) => <DocumentTileFace document={document} />}
                    actionsFor={(document) => documentQuickActions(db, document, documentHref(document))}
                    onOpen={(document) => router.push(documentHref(document))}
                    onReorder={saveOrder}
                    scrollableRef={scrollRef}
                    add={{ label: newItemLabel(category.builtinKey), onPress: addDocument }}
                  />
                )}
              </View>
            ) : (
              <>
                {months.length === 0 && documents.length > 0 && (
                  <Text style={styles.empty}>{t('folderScreen.noDocumentsFound')}</Text>
                )}

                {months.map((month) => (
                  <View key={month.key} style={styles.month}>
                    <SectionHeader title={month.title} />
                    <WhiteCard style={styles.card}>
                      {month.documents.map((document, index) => (
                        <Fragment key={document.id}>
                          {index > 0 && <View style={[styles.separator, iconRow.large && styles.separatorLarge]} />}
                          <FolderRow
                            document={document}
                            actions={documentQuickActions(db, document, documentHref(document))}
                            onPress={() => {
                              if (!selection.selecting) router.push(documentHref(document));
                              else if (document.imageCount > 0) selection.toggle(document.id);
                            }}
                            onLongPress={(rect) =>
                              setMenu({
                                rect,
                                tile: (
                                  // The lifted copy of the row: only a picture, VoiceOver reads the menu
                                  <View
                                    style={styles.menuTile}
                                    accessibilityElementsHidden
                                    importantForAccessibility="no-hide-descendants">
                                    <FolderRow
                                      document={document}
                                      actions={[]}
                                      onPress={() => undefined}
                                      onLongPress={() => undefined}
                                    />
                                  </View>
                                ),
                                actions: documentQuickActions(db, document, documentHref(document)),
                              })
                            }
                            selection={
                              selection.selecting
                                ? { selected: selection.selected.has(document.id), disabled: document.imageCount === 0 }
                                : undefined
                            }
                          />
                        </Fragment>
                      ))}
                    </WhiteCard>
                  </View>
                ))}

                {!selection.selecting && (
                  <Pressable
                    onPress={addDocument}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.add,
                      iconRow.addRow,
                      { borderColor: dashed },
                      pressed && { backgroundColor: tint },
                    ]}>
                    <Icon name="plus" tintColor={onTint} size={24} />
                    <Text style={[styles.addLabel, iconRow.addLabel, { color: onTint }]}>{newItemLabel(category.builtinKey)}</Text>
                  </Pressable>
                )}
              </>
            )}
          </>
        )}
      </TileScrollView>

      {selection.selecting && (
        <View style={[styles.sendBar, { bottom: floatingBarBottom(insets.bottom) }]}>
          <PrimaryButton
            label={t('folderScreen.sendTogether', { count: selectedIds.length })}
            symbol="square.and.arrow.up"
            disabled={selectedIds.length === 0}
            gradient={gradient}
            shadow={tintedShadow(categoryShadowRgb(category.colors))}
            onPress={sendTogether}
          />
        </View>
      )}

      <ActionSheet
        visible={sheetOpen}
        title={t('folderScreen.sheetTitle', { name: category.name })}
        subtitle={t('common.documents', { count: documents.length })}
        actions={sheetActions}
        onClose={() => setSheetOpen(false)}
      />
      <QuickActionMenu target={menu} onClose={() => setMenu(null)} />
    </GestureHandlerRootView>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  flex: {
    flex: 1,
    backgroundColor: c.background,
  },
  page: {
    gap: 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerRight: {
    flexDirection: 'row',
    gap: 10,
  },
  done: {
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: 22,
    justifyContent: 'center',
  },
  doneText: {
    fontSize: 16,
    fontFamily: FONTS.semiBold,
  },
  title: {
    marginTop: 22,
    fontSize: 30,
    lineHeight: 36,
    fontFamily: FONTS.bold,
    color: c.text,
  },
  subtitle: {
    marginTop: 4,
    fontSize: 15,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  search: {
    marginTop: 18,
  },
  viewSwitch: {
    marginTop: 18,
  },
  taxButton: {
    marginTop: 18,
  },
  chips: {
    marginTop: 18,
  },
  hint: {
    marginTop: 18,
    fontSize: 14,
    fontFamily: FONTS.regular,
    color: c.textOnLilac,
  },
  grid: {
    marginTop: 14,
  },
  empty: {
    marginTop: 26,
    fontSize: 15,
    fontFamily: FONTS.regular,
    textAlign: 'center',
    color: c.textSecondary,
  },
  month: {
    marginTop: 26,
    gap: 12,
  },
  card: {
    paddingVertical: 4,
  },
  separator: {
    height: 1,
    marginLeft: FOLDER_ROW_INSET,
    marginRight: 16,
    backgroundColor: c.separator,
  },
  separatorLarge: {
    marginLeft: 16, // no icon column to start after
  },
  menuTile: {
    flex: 1,
    backgroundColor: c.surface,
    borderRadius: 18,
    overflow: 'hidden',
  },
  add: {
    marginTop: 14,
    minHeight: 76,
    paddingVertical: 12,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderRadius: 22,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  addLabel: {
    fontSize: 15,
    fontFamily: FONTS.medium,
  },
  sendBar: {
    position: 'absolute',
    left: Spacing.side,
    right: Spacing.side,
  },
});
