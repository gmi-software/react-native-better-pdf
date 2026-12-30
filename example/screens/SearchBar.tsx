import { useState, type RefObject } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type {
  PdfSearchChangeEvent,
  PdfSearchResult,
  PdfViewRef,
} from 'react-native-better-pdf';
import { describeError } from '../describeError';
import { Button, colors } from '../ui';

const LISTED_RESULTS = 50;

/**
 * Find in document: query field, previous / next, "current / total", a
 * toggle between the default and custom highlight colours, and the list of
 * results. Long-press "List" to time reading all of them.
 */
export function SearchBar({
  pdf,
  state,
  isCustomColor,
  onToggleColor,
}: {
  pdf: RefObject<PdfViewRef | null>;
  state: PdfSearchChangeEvent | null;
  isCustomColor: boolean;
  onToggleColor: () => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PdfSearchResult[] | null>(null);
  const [summary, setSummary] = useState('');

  const list = async (limit?: number) => {
    const started = performance.now();
    try {
      const found = await pdf.current?.getSearchResults({ limit });
      if (found == null) return;
      const ms = Math.round(performance.now() - started);
      setResults(found.slice(0, LISTED_RESULTS));
      setSummary(`${found.length} results (${ms} ms)`);
    } catch (error) {
      setResults([]);
      setSummary(`results: ${describeError(error)}`);
    }
  };

  return (
    <>
      <View style={styles.row}>
        <TextInput
          testID="search-input"
          style={styles.input}
          placeholder="Find in document"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          value={query}
          onChangeText={(text) => {
            setQuery(text);
            setResults(null);
            pdf.current?.search(text);
          }}
        />
        <Text testID="search-status" style={styles.status}>
          {formatStatus(state)}
        </Text>
        <Button title="Prev" onPress={() => pdf.current?.searchPrevious()} />
        <Button title="Next" onPress={() => pdf.current?.searchNext()} />
        <Button
          title={isCustomColor ? 'Blue' : 'Yellow'}
          onPress={onToggleColor}
        />
        <Button
          title="List"
          onPress={() => list(LISTED_RESULTS)}
          onLongPress={() => list()}
        />
      </View>
      {results != null && (
        <View style={styles.row}>
          <Text testID="search-results" style={styles.status}>
            {summary}
          </Text>
          <ScrollView horizontal keyboardShouldPersistTaps="handled">
            {results.map((result, index) => (
              <Button
                key={index}
                title={formatResult(result, index)}
                selected={index === state?.currentMatch}
                onPress={() => pdf.current?.goToSearchResult(index)}
              />
            ))}
          </ScrollView>
        </View>
      )}
    </>
  );
}

/** "2: p10 57,51": the result's page (1-based) and where it starts on it. */
function formatResult({ page, rects }: PdfSearchResult, index: number) {
  const [first] = rects;
  const at =
    first == null ? '' : ` ${Math.round(first.x)},${Math.round(first.y)}`;
  return `${index + 1}: p${page + 1}${at}`;
}

function formatStatus(state: PdfSearchChangeEvent | null): string {
  if (state == null || state.query === '') return '';
  if (!state.isSupported) return 'n/a';
  const position =
    state.currentMatch === undefined ? 0 : state.currentMatch + 1;
  return `${position} / ${state.matchCount}${state.isComplete ? '' : '…'}`;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: colors.card,
  },
  input: {
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.muted,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    color: colors.text,
  },
  status: {
    minWidth: 56,
    textAlign: 'center',
    fontSize: 13,
    color: colors.muted,
    fontVariant: ['tabular-nums'],
  },
});
