import AsyncStorage from '@react-native-async-storage/async-storage';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { StatusBar } from 'expo-status-bar';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  FlatList,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

const STORAGE_KEY = 'staybroke.budget.v1';
const CATEGORIES = [
  'Groceries',
  'Restaurants',
  'Transportation',
  'Housing',
  'Utilities',
  'Healthcare',
  'Shopping',
  'Entertainment',
  'Subscriptions',
  'Personal Care',
  'Travel',
  'Education',
  'Gifts & Donations',
  'Pets',
  'Other',
];

const webDateInputStyle: CSSProperties = {
  boxSizing: 'border-box',
  width: 'calc(100% - 20px)',
  display: 'block',
  height: 44,
  marginBottom: 8,
  marginLeft: 'auto',
  marginRight: 'auto',
  padding: '0 8px',
  color: '#111',
  backgroundColor: '#fff',
  border: '2px inset #fff',
  fontSize: 16,
};

type Expense = {
  id: string;
  category: string;
  amount: number;
};

type StoredBudget = {
  targetAmount: number;
  startDate: string;
  endDate: string;
  expenses: Expense[];
};

type AmountTarget = 'target' | 'spent';
type Dialog = 'category' | 'startDate' | 'endDate' | null;

function dateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseDateKey(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const [, year, month, day] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  return dateKey(date) === value ? date : null;
}

function shiftDate(date: Date, days: number) {
  const shifted = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  shifted.setDate(shifted.getDate() + days);
  return shifted;
}

function daysBetween(start: Date, end: Date) {
  const startUtc = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
  const endUtc = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
  return Math.round((endUtc - startUtc) / 86_400_000);
}

function formatDate(date: Date) {
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}/${date.getFullYear()}`;
}

function formatCompactDate(date: Date) {
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}/${String(date.getFullYear()).slice(-2)}`;
}

function formatMoney(amount: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(amount);
}

function escapeCsv(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isStoredBudget(value: unknown): value is StoredBudget {
  if (!isRecord(value)) return false;
  if (
    typeof value.targetAmount !== 'number' ||
    !Number.isFinite(value.targetAmount) ||
    value.targetAmount < 0 ||
    typeof value.startDate !== 'string' ||
    !parseDateKey(value.startDate) ||
    typeof value.endDate !== 'string' ||
    !parseDateKey(value.endDate) ||
    !Array.isArray(value.expenses)
  ) {
    return false;
  }

  return value.expenses.every(
    (expense: unknown) =>
      isRecord(expense) &&
      typeof expense.id === 'string' &&
      typeof expense.category === 'string' &&
      typeof expense.amount === 'number' &&
      Number.isFinite(expense.amount) &&
      expense.amount > 0,
  );
}

function createDefaultBudget(): StoredBudget {
  const today = new Date();
  return {
    targetAmount: 0,
    startDate: dateKey(today),
    endDate: dateKey(shiftDate(today, 30)),
    expenses: [],
  };
}

function BevelButton({
  children,
  onPress,
  style,
  disabled = false,
  accessibilityLabel,
}: {
  children: React.ReactNode;
  onPress: () => void;
  style?: object;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.bevelButton,
        disabled && styles.disabledButton,
        pressed && !disabled && styles.pressedButton,
        style,
      ]}
    >
      {children}
    </Pressable>
  );
}

function FieldFrame({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: object;
}) {
  return <View style={[styles.fieldFrame, style]}>{children}</View>;
}

export default function App() {
  const [budget, setBudget] = useState<StoredBudget>(createDefaultBudget);
  const [loaded, setLoaded] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [category, setCategory] = useState('');
  const [spentAmount, setSpentAmount] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [amountTarget, setAmountTarget] = useState<AmountTarget | null>(null);
  const [amountDraft, setAmountDraft] = useState('');
  const [dateDraft, setDateDraft] = useState(new Date());
  const [categorySearch, setCategorySearch] = useState('');
  const [notice, setNotice] = useState('');
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [editDialog, setEditDialog] = useState<'menu' | 'confirm' | null>(null);
  const [clearingData, setClearingData] = useState(false);
  const pendingSaveRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let active = true;

    async function loadBudget() {
      try {
        const saved = await AsyncStorage.getItem(STORAGE_KEY);
        if (saved === null) return;

        const parsed: unknown = JSON.parse(saved);
        if (!isStoredBudget(parsed)) {
          throw new Error('Saved budget data has an invalid format.');
        }

        if (active) setBudget(parsed);
      } catch {
        if (active) {
          setStorageError('Saved data could not be loaded. A new budget has been started.');
        }
      } finally {
        if (active) setLoaded(true);
      }
    }

    void loadBudget();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!loaded) return;

    const save = pendingSaveRef.current
      .catch(() => undefined)
      .then(() => AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(budget)));
    pendingSaveRef.current = save;
    void save.catch(() => {
      setStorageError('Your changes could not be saved on this device.');
    });
  }, [budget, loaded]);

  const startDate = useMemo(
    () => parseDateKey(budget.startDate) ?? new Date(),
    [budget.startDate],
  );
  const endDate = useMemo(
    () => parseDateKey(budget.endDate) ?? new Date(),
    [budget.endDate],
  );
  const totalSpent = useMemo(
    () => budget.expenses.reduce((total, expense) => total + expense.amount, 0),
    [budget.expenses],
  );
  const amountLeft = budget.targetAmount - totalSpent;
  const daysLeft = Math.max(0, daysBetween(new Date(), endDate));
  const dailyBudget = daysLeft > 0 ? amountLeft / daysLeft : 0;
  const filteredCategories = CATEGORIES.filter((item) =>
    item.toLocaleLowerCase().includes(categorySearch.trim().toLocaleLowerCase()),
  );

  function openAmountPad(target: AmountTarget) {
    setAmountDraft(
      target === 'target'
        ? budget.targetAmount > 0
          ? String(budget.targetAmount)
          : ''
        : spentAmount,
    );
    setAmountTarget(target);
    setNotice('');
  }

  function pressDigit(key: string) {
    setAmountDraft((current) => {
      if (key === '.') {
        return current.includes('.') ? current : `${current || '0'}.`;
      }

      const decimalIndex = current.indexOf('.');
      if (decimalIndex !== -1 && current.length - decimalIndex > 2) return current;
      if (current === '0') return key;
      if (current === '-0') return `-${key}`;
      return `${current}${key}`;
    });
  }

  function removeDigit() {
    setAmountDraft((current) => current.slice(0, -1));
  }

  function commitAmount() {
    const amount = Number(amountDraft);
    if (!Number.isFinite(amount) || amount <= 0) {
      setNotice('Enter an amount greater than zero.');
      return;
    }

    if (amountTarget === 'target') {
      setBudget((current) => ({ ...current, targetAmount: amount }));
    } else {
      setSpentAmount(amount.toFixed(2));
    }

    setAmountTarget(null);
    setNotice('');
  }

  function openDatePicker(which: 'startDate' | 'endDate') {
    setDateDraft(which === 'startDate' ? startDate : endDate);
    setDialog(which);
    setNotice('');
  }

  function onDateChange(_event: DateTimePickerEvent, selectedDate?: Date) {
    if (selectedDate) setDateDraft(selectedDate);
  }

  function commitDate() {
    if (dialog === 'startDate') {
      const nextEndDate =
        daysBetween(dateDraft, endDate) < 0 ? dateDraft : endDate;
      setBudget((current) => ({
        ...current,
        startDate: dateKey(dateDraft),
        endDate: dateKey(nextEndDate),
      }));
    } else if (dialog === 'endDate') {
      const nextEndDate = daysBetween(startDate, dateDraft) < 0 ? startDate : dateDraft;
      setBudget((current) => ({ ...current, endDate: dateKey(nextEndDate) }));
    }
    setDialog(null);
  }

  function enterExpense() {
    const amount = Number(spentAmount);
    if (!category) {
      setNotice('Choose a category before entering an expense.');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setNotice('Enter a spending amount greater than zero.');
      return;
    }

    setBudget((current) => ({
      ...current,
      expenses: [
        ...current.expenses,
        { id: `${Date.now()}-${Math.random()}`, category, amount },
      ],
    }));
    setCategory('');
    setSpentAmount('');
    setNotice('Expense entered.');
    Keyboard.dismiss();
  }

  function clearEntry() {
    setCategory('');
    setSpentAmount('');
    setNotice('');
  }

  async function clearAllData() {
    setClearingData(true);
    setNotice('');

    try {
      await pendingSaveRef.current.catch(() => undefined);
      await AsyncStorage.removeItem(STORAGE_KEY);
      setBudget(createDefaultBudget());
      setCategory('');
      setSpentAmount('');
      setAmountDraft('');
      setAmountTarget(null);
      setCategorySearch('');
      setStorageError('');
      setNotice('All budget data has been cleared.');
    } catch {
      setNotice('Could not clear saved data. Please try again.');
    } finally {
      setEditDialog(null);
      setClearingData(false);
    }
  }

  function removeExpense(id: string) {
    setBudget((current) => ({
      ...current,
      expenses: current.expenses.filter((expense) => expense.id !== id),
    }));
  }

  async function exportSpendingLog() {
    setFileMenuOpen(false);
    setNotice('');
    setExporting(true);

    const csvRows = budget.expenses.map((expense) => {
      const percent =
        budget.targetAmount > 0
          ? `${Number(((expense.amount / budget.targetAmount) * 100).toFixed(1))}%`
          : '';
      return [
        escapeCsv(expense.category),
        escapeCsv(expense.amount.toFixed(2)),
        escapeCsv(percent),
      ].join(',');
    });
    const csv = `\uFEFF${['Category,Amount,Percent', ...csvRows].join('\r\n')}`;
    const fileName = `StayBroke-Spending-${dateKey(new Date())}-${Date.now()}.csv`;

    try {
      if (Platform.OS === 'web') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setNotice('CSV downloaded.');
        return;
      }

      const [fileSystem, sharing] = await Promise.all([
        import('expo-file-system'),
        import('expo-sharing'),
      ]);
      if (!(await sharing.isAvailableAsync())) {
        setNotice('CSV sharing is not available on this device.');
        return;
      }

      const file = new fileSystem.File(fileSystem.Paths.cache, fileName);
      file.create({ overwrite: true });
      await file.write(csv);
      await sharing.shareAsync(file.uri, {
        dialogTitle: 'Export spending log',
        mimeType: 'text/csv',
        UTI: 'public.comma-separated-values-text',
      });
      setNotice('CSV is ready to save or share.');
    } catch {
      setNotice('Could not export the spending log. Please try again.');
    } finally {
      setExporting(false);
    }
  }

  const isAmountModalOpen = amountTarget !== null;
  const dateDialog = dialog === 'startDate' || dialog === 'endDate';

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style="light" />
        <View style={styles.desktop}>
          <View style={styles.window}>
          <View style={styles.titleBar}>
            <View style={styles.titleIcon}>
              <Text style={styles.titleIconText}>$</Text>
            </View>
            <Text style={styles.titleText}>StayBroke</Text>
            <View style={styles.windowControls}>
              <Text style={styles.windowControl}>_</Text>
              <Text style={styles.windowControl}>□</Text>
              <Text style={styles.windowControl}>×</Text>
              </View>
            </View>

          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.menuBar}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open File menu"
                onPress={() => setFileMenuOpen(true)}
                style={({ pressed }) => [
                  styles.menuItem,
                  pressed && styles.menuItemPressed,
                ]}
              >
                <Text style={styles.menuItemText}>File</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open Edit menu"
                onPress={() => setEditDialog('menu')}
                style={({ pressed }) => [
                  styles.menuItem,
                  pressed && styles.menuItemPressed,
                ]}
              >
                <Text style={styles.menuItemText}>Edit</Text>
              </Pressable>
            </View>

            <View style={styles.dateRow}>
              <View style={styles.dateColumn}>
                <Text style={styles.label}>START DATE</Text>
                <BevelButton
                  accessibilityLabel={`Choose start date, ${formatDate(startDate)}`}
                  onPress={() => openDatePicker('startDate')}
                  style={styles.dateButton}
                >
                  <Text numberOfLines={1} style={[styles.controlText, styles.compactDate]}>
                    {formatCompactDate(startDate)}
                  </Text>
                  <Text style={styles.dateGlyph}>▦</Text>
                </BevelButton>
              </View>
              <View style={styles.dateColumn}>
                <Text style={styles.label}>END DATE</Text>
                <BevelButton
                  accessibilityLabel={`Choose end date, ${formatDate(endDate)}`}
                  onPress={() => openDatePicker('endDate')}
                  style={styles.dateButton}
                >
                  <Text numberOfLines={1} style={[styles.controlText, styles.compactDate]}>
                    {formatCompactDate(endDate)}
                  </Text>
                  <Text style={styles.dateGlyph}>▦</Text>
                </BevelButton>
              </View>
              <View style={styles.dateColumn}>
                <Text style={styles.label}>TARGET</Text>
                <BevelButton
                  accessibilityLabel={
                    budget.targetAmount > 0
                      ? `Set target budget amount, currently ${formatMoney(budget.targetAmount)}`
                      : 'Set target budget amount'
                  }
                  onPress={() => openAmountPad('target')}
                  style={styles.targetRowButton}
                >
                  <Text
                    adjustsFontSizeToFit
                    numberOfLines={1}
                    style={[
                      styles.targetRowValue,
                      budget.targetAmount === 0 && styles.targetPlaceholder,
                    ]}
                  >
                    {budget.targetAmount > 0 ? formatMoney(budget.targetAmount) : 'Set amount'}
                  </Text>
                  <Text style={styles.editGlyph}>✎</Text>
                </BevelButton>
              </View>
            </View>

            <View style={styles.groupBox}>
              <Text style={styles.groupTitle}>NEW EXPENSE</Text>
              <Text style={styles.label}>CATEGORY</Text>
              <BevelButton
                accessibilityLabel={category ? `Category: ${category}` : 'Choose expense category'}
                onPress={() => {
                  setCategorySearch('');
                  setDialog('category');
                  setNotice('');
                }}
                style={styles.selectButton}
              >
                <Text style={[styles.controlText, !category && styles.placeholder]}>
                  {category || 'Select a category...'}
                </Text>
                <Text style={styles.dropdownGlyph}>▼</Text>
              </BevelButton>

              <Text style={[styles.label, styles.amountLabel]}>AMOUNT SPENT</Text>
              <BevelButton
                accessibilityLabel={
                  spentAmount
                    ? `Spending amount ${formatMoney(Number(spentAmount))}`
                    : 'Enter spending amount'
                }
                onPress={() => openAmountPad('spent')}
                style={styles.spentButton}
              >
                <Text style={[styles.controlText, !spentAmount && styles.placeholder]}>
                  {spentAmount ? formatMoney(Number(spentAmount)) : '$0.00'}
                </Text>
                <Text style={styles.editGlyph}>✎</Text>
              </BevelButton>

              <View style={styles.actionRow}>
                <BevelButton onPress={enterExpense} style={styles.actionButton}>
                  <Text style={styles.buttonText}>Enter</Text>
                </BevelButton>
                <BevelButton onPress={clearEntry} style={styles.actionButton}>
                  <Text style={styles.buttonText}>Clear</Text>
                </BevelButton>
              </View>
            </View>

            <View style={styles.groupBox}>
              <Text style={styles.groupTitle}>BUDGET BREAKDOWN</Text>
              <View style={styles.statRow}>
                <Text style={styles.statLabel}>Amount left</Text>
                <FieldFrame style={styles.statValueBox}>
                  <Text
                    style={[
                      styles.statValue,
                      amountLeft < 0 && styles.overBudget,
                    ]}
                  >
                    {formatMoney(amountLeft)}
                  </Text>
                </FieldFrame>
              </View>
              <View style={styles.statRow}>
                <Text style={styles.statLabel}>Days left</Text>
                <FieldFrame style={styles.statValueBox}>
                  <Text style={styles.statValue}>{daysLeft}</Text>
                </FieldFrame>
              </View>
              <View style={styles.statRow}>
                <Text style={styles.statLabel}>Budget per day</Text>
                <FieldFrame style={styles.statValueBox}>
                  <Text
                    style={[
                      styles.statValue,
                      dailyBudget < 0 && styles.overBudget,
                    ]}
                  >
                    {formatMoney(dailyBudget)}
                  </Text>
                </FieldFrame>
              </View>
              <Text style={styles.budgetHint}>
                {daysLeft === 0
                  ? 'Your budget period ends today.'
                  : `Based on ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} remaining.`}
              </Text>
            </View>

            <View style={styles.groupBox}>
              <Text style={styles.groupTitle}>SPENDING LOG</Text>
              <View style={styles.totalRow}>
                <Text style={[styles.totalText, styles.categoryColumn]}>TOTAL SPENT</Text>
                <Text style={[styles.totalText, styles.amountColumn]}>
                  {formatMoney(totalSpent)}
                </Text>
                <Text style={[styles.totalText, styles.percentColumn]}>
                  {budget.targetAmount > 0
                    ? `${Number(((totalSpent / budget.targetAmount) * 100).toFixed(1))}%`
                    : '—'}
                </Text>
                <View style={styles.removeColumn} />
              </View>
              <View style={styles.listHeader}>
                <Text style={[styles.listHeaderText, styles.categoryColumn]}>CATEGORY</Text>
                <Text style={[styles.listHeaderText, styles.amountColumn]}>AMOUNT</Text>
                <Text style={[styles.listHeaderText, styles.percentColumn]}>%</Text>
                <View style={styles.removeColumn} />
              </View>
              {budget.expenses.length === 0 ? (
                <View style={styles.emptyList}>
                  <Text style={styles.emptyText}>No expenses entered yet.</Text>
                </View>
              ) : (
                [...budget.expenses].reverse().map((expense) => {
                  const percentage =
                    budget.targetAmount > 0
                      ? (expense.amount / budget.targetAmount) * 100
                      : null;
                  return (
                    <View key={expense.id} style={styles.expenseRow}>
                      <Text numberOfLines={1} style={[styles.expenseText, styles.categoryColumn]}>
                        {expense.category}
                      </Text>
                      <Text style={[styles.expenseText, styles.amountColumn]}>
                        {formatMoney(expense.amount)}
                      </Text>
                      <Text style={[styles.expenseText, styles.percentColumn]}>
                        {percentage === null
                          ? '—'
                          : `${Number(percentage.toFixed(1))}%`}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ${expense.category} expense`}
                        onPress={() => removeExpense(expense.id)}
                        style={styles.removeButton}
                      >
                        <Text style={styles.removeText}>×</Text>
                      </Pressable>
                    </View>
                  );
                })
              )}
            </View>

            {notice ? (
              <Text
                accessibilityLiveRegion="polite"
                style={[
                  styles.notice,
                  [
                    'Expense entered.',
                    'CSV is ready to save or share.',
                    'CSV downloaded.',
                    'All budget data has been cleared.',
                  ].includes(notice) && styles.successNotice,
                ]}
              >
                {notice}
              </Text>
            ) : null}
            {storageError ? (
              <Text accessibilityLiveRegion="polite" style={styles.storageError}>
                {storageError}
              </Text>
            ) : null}

            <Text style={styles.footer}>StayBroke 1.0  |  All amounts in USD</Text>
          </ScrollView>
        </View>
      </View>

      <Modal
        animationType="fade"
        transparent
        visible={fileMenuOpen}
        onRequestClose={() => setFileMenuOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.dialogWindow, styles.fileDialog]}>
            <View style={styles.dialogTitleBar}>
              <Text style={styles.dialogTitle}>File</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close File menu"
                onPress={() => setFileMenuOpen(false)}
              >
                <Text style={styles.dialogClose}>×</Text>
              </Pressable>
            </View>
            <Text style={styles.fileDialogHint}>
              {Platform.OS === 'web'
                ? 'Download the spending log as a CSV file.'
                : 'Export the spending log to a CSV file you can save or share.'}
            </Text>
            <BevelButton
              disabled={exporting}
              onPress={() => void exportSpendingLog()}
              style={styles.fileMenuOption}
            >
              <Text style={styles.fileMenuOptionText}>
                {exporting
                  ? 'Creating CSV...'
                  : Platform.OS === 'web'
                    ? 'Download spending log as CSV'
                    : 'Export spending log as CSV'}
              </Text>
            </BevelButton>
            <BevelButton
              onPress={() => setFileMenuOpen(false)}
              style={styles.fileMenuCancel}
            >
              <Text style={styles.buttonText}>Cancel</Text>
            </BevelButton>
          </View>
        </View>
      </Modal>

      <Modal
        animationType="fade"
        transparent
        visible={editDialog !== null}
        onRequestClose={() => setEditDialog(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.dialogWindow, styles.fileDialog]}>
            <View style={styles.dialogTitleBar}>
              <Text style={styles.dialogTitle}>
                {editDialog === 'confirm' ? 'Confirm Clear' : 'Edit'}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close Edit menu"
                onPress={() => setEditDialog(null)}
              >
                <Text style={styles.dialogClose}>×</Text>
              </Pressable>
            </View>
            {editDialog === 'confirm' ? (
              <>
                <Text style={styles.fileDialogHint}>
                  This clears your target, date range, and all spending entries saved on this
                  device. This cannot be undone.
                </Text>
                <View style={styles.dialogActions}>
                  <BevelButton
                    disabled={clearingData}
                    onPress={() => setEditDialog(null)}
                    style={styles.dialogAction}
                  >
                    <Text style={styles.buttonText}>Cancel</Text>
                  </BevelButton>
                  <BevelButton
                    disabled={clearingData}
                    onPress={() => void clearAllData()}
                    style={styles.destructiveAction}
                  >
                    <Text style={styles.destructiveButtonText}>
                      {clearingData ? 'Clearing...' : 'Clear all data'}
                    </Text>
                  </BevelButton>
                </View>
              </>
            ) : (
              <>
                <Text style={styles.fileDialogHint}>
                  Manage your saved budget data on this device.
                </Text>
                <BevelButton
                  disabled={!loaded || clearingData}
                  onPress={() => setEditDialog('confirm')}
                  style={styles.fileMenuOption}
                >
                  <Text style={styles.destructiveButtonText}>
                    {loaded ? 'Clear all data...' : 'Loading saved data...'}
                  </Text>
                </BevelButton>
                <BevelButton
                  onPress={() => setEditDialog(null)}
                  style={styles.fileMenuCancel}
                >
                  <Text style={styles.buttonText}>Cancel</Text>
                </BevelButton>
              </>
            )}
          </View>
        </View>
      </Modal>

      <Modal
        animationType="fade"
        transparent
        visible={isAmountModalOpen}
        onRequestClose={() => setAmountTarget(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.dialogWindow, styles.keypadDialog]}>
            <View style={styles.dialogTitleBar}>
              <Text style={styles.dialogTitle}>
                {amountTarget === 'target' ? 'Set Target Amount' : 'Enter Spending Amount'}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close number pad"
                onPress={() => setAmountTarget(null)}
              >
                <Text style={styles.dialogClose}>×</Text>
              </Pressable>
            </View>
            <FieldFrame style={styles.keypadDisplay}>
              <Text numberOfLines={1} style={styles.keypadValue}>
                {amountDraft ? `$${amountDraft}` : '$0.00'}
              </Text>
            </FieldFrame>
            <View style={styles.keypadGrid}>
              {['7', '8', '9', '4', '5', '6', '1', '2', '3', 'C', '0', '.'].map(
                (key) => (
                  <BevelButton
                    key={key}
                    onPress={() => {
                      if (key === 'C') setAmountDraft('');
                      else pressDigit(key);
                    }}
                    style={styles.keypadKey}
                  >
                    <Text style={styles.keypadKeyText}>{key}</Text>
                  </BevelButton>
                ),
              )}
            </View>
            {notice ? <Text style={styles.modalNotice}>{notice}</Text> : null}
            <View style={styles.dialogActions}>
              <BevelButton onPress={removeDigit} style={styles.dialogAction}>
                <Text style={styles.buttonText}>⌫</Text>
              </BevelButton>
              <BevelButton onPress={() => setAmountTarget(null)} style={styles.dialogAction}>
                <Text style={styles.buttonText}>Cancel</Text>
              </BevelButton>
              <BevelButton onPress={commitAmount} style={styles.dialogAction}>
                <Text style={styles.buttonText}>OK</Text>
              </BevelButton>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        animationType="fade"
        transparent
        visible={dialog === 'category'}
        onRequestClose={() => setDialog(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.dialogWindow, styles.categoryDialog]}>
            <View style={styles.dialogTitleBar}>
              <Text style={styles.dialogTitle}>Choose Category</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close categories"
                onPress={() => setDialog(null)}
              >
                <Text style={styles.dialogClose}>×</Text>
              </Pressable>
            </View>
            <TextInput
              accessibilityLabel="Search categories"
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setCategorySearch}
              placeholder="Search categories..."
              placeholderTextColor="#777"
              returnKeyType="search"
              style={styles.searchInput}
              value={categorySearch}
            />
            <FlatList
              data={filteredCategories}
              keyboardShouldPersistTaps="handled"
              keyExtractor={(item) => item}
              ListEmptyComponent={
                <Text style={styles.noCategories}>No matching categories.</Text>
              }
              style={styles.categoryList}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setCategory(item);
                    setDialog(null);
                  }}
                  style={({ pressed }) => [
                    styles.categoryOption,
                    pressed && styles.categoryOptionPressed,
                  ]}
                >
                  <Text style={styles.categoryOptionText}>{item}</Text>
                  <Text style={styles.categoryChevron}>›</Text>
                </Pressable>
              )}
            />
            <BevelButton onPress={() => setDialog(null)} style={styles.categoryCancel}>
              <Text style={styles.buttonText}>Cancel</Text>
            </BevelButton>
          </View>
        </View>
      </Modal>

      <Modal
        animationType="fade"
        transparent
        visible={dateDialog}
        onRequestClose={() => setDialog(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.dialogWindow, styles.dateDialog]}>
            <View style={styles.dialogTitleBar}>
              <Text style={styles.dialogTitle}>
                Choose {dialog === 'startDate' ? 'Start' : 'End'} Date
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close date picker"
                onPress={() => setDialog(null)}
              >
                <Text style={styles.dialogClose}>×</Text>
              </Pressable>
            </View>
            {Platform.OS === 'web' ? (
              <input
                aria-label={`Choose ${dialog === 'startDate' ? 'start' : 'end'} date`}
                max={dialog === 'startDate' ? dateKey(endDate) : undefined}
                min={dialog === 'endDate' ? dateKey(startDate) : undefined}
                onChange={(event) => {
                  const selectedDate = parseDateKey(event.currentTarget.value);
                  if (selectedDate) setDateDraft(selectedDate);
                }}
                style={webDateInputStyle}
                type="date"
                value={dateKey(dateDraft)}
              />
            ) : (
              <DateTimePicker
                display={Platform.OS === 'ios' ? 'spinner' : 'calendar'}
                maximumDate={dialog === 'startDate' ? endDate : undefined}
                minimumDate={dialog === 'endDate' ? startDate : undefined}
                mode="date"
                onChange={onDateChange}
                style={styles.datePicker}
                value={dateDraft}
              />
            )}
            <View style={styles.dialogActions}>
              <BevelButton onPress={() => setDialog(null)} style={styles.dialogAction}>
                <Text style={styles.buttonText}>Cancel</Text>
              </BevelButton>
              <BevelButton onPress={commitDate} style={styles.dialogAction}>
                <Text style={styles.buttonText}>OK</Text>
              </BevelButton>
            </View>
          </View>
        </View>
      </Modal>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#008080',
  },
  desktop: {
    flex: 1,
    paddingHorizontal: 10,
    paddingTop: 5,
    paddingBottom: 3,
    backgroundColor: '#008080',
  },
  window: {
    flex: 1,
    borderWidth: 2,
    borderTopColor: '#fff',
    borderLeftColor: '#fff',
    borderRightColor: '#404040',
    borderBottomColor: '#404040',
    backgroundColor: '#c0c0c0',
  },
  titleBar: {
    height: 36,
    backgroundColor: '#000080',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
  },
  titleIcon: {
    width: 23,
    height: 23,
    backgroundColor: '#c0c0c0',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 7,
    borderWidth: 1,
    borderTopColor: '#fff',
    borderLeftColor: '#fff',
    borderRightColor: '#404040',
    borderBottomColor: '#404040',
  },
  titleIconText: {
    color: '#ffeb00',
    fontSize: 16,
    fontWeight: '900',
    textShadowColor: '#000',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 1,
  },
  titleText: {
    flex: 1,
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  windowControls: {
    flexDirection: 'row',
    gap: 3,
  },
  windowControl: {
    color: '#000',
    backgroundColor: '#c0c0c0',
    borderWidth: 1,
    borderTopColor: '#fff',
    borderLeftColor: '#fff',
    borderRightColor: '#404040',
    borderBottomColor: '#404040',
    width: 21,
    height: 20,
    textAlign: 'center',
    textAlignVertical: 'center',
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 17,
  },
  content: {
    paddingHorizontal: 12,
    paddingBottom: 16,
  },
  menuBar: {
    height: 35,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: '#808080',
    marginBottom: 12,
  },
  menuItem: {
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  menuItemPressed: {
    backgroundColor: '#000080',
  },
  menuItemText: {
    color: '#111',
    fontSize: 13,
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
    marginBottom: 12,
  },
  dateColumn: {
    flex: 1,
    minWidth: 0,
  },
  label: {
    color: '#333',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    marginBottom: 5,
  },
  dateButton: {
    height: 44,
    paddingHorizontal: 6,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  compactDate: {
    fontSize: 12,
  },
  controlText: {
    color: '#111',
    fontSize: 15,
    fontVariant: ['tabular-nums'],
  },
  dateGlyph: {
    color: '#000080',
    fontSize: 15,
  },
  targetRowButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
  },
  targetRowValue: {
    flex: 1,
    marginRight: 2,
    color: '#000080',
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  targetPlaceholder: {
    color: '#666',
    fontSize: 12,
  },
  editGlyph: {
    color: '#404040',
    fontSize: 14,
  },
  groupBox: {
    padding: 11,
    paddingTop: 16,
    borderWidth: 2,
    borderTopColor: '#808080',
    borderLeftColor: '#808080',
    borderRightColor: '#fff',
    borderBottomColor: '#fff',
    marginBottom: 13,
  },
  groupTitle: {
    position: 'absolute',
    top: -9,
    left: 9,
    backgroundColor: '#c0c0c0',
    paddingHorizontal: 5,
    color: '#000080',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  fieldFrame: {
    backgroundColor: '#fff',
    borderWidth: 2,
    borderTopColor: '#404040',
    borderLeftColor: '#404040',
    borderRightColor: '#fff',
    borderBottomColor: '#fff',
  },
  selectButton: {
    minHeight: 44,
    paddingHorizontal: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  placeholder: {
    color: '#777',
  },
  dropdownGlyph: {
    color: '#111',
    fontSize: 13,
  },
  amountLabel: {
    marginTop: 12,
  },
  spentButton: {
    minHeight: 44,
    paddingHorizontal: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  bevelButton: {
    backgroundColor: '#c0c0c0',
    borderWidth: 2,
    borderTopColor: '#fff',
    borderLeftColor: '#fff',
    borderRightColor: '#404040',
    borderBottomColor: '#404040',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressedButton: {
    borderTopColor: '#404040',
    borderLeftColor: '#404040',
    borderRightColor: '#fff',
    borderBottomColor: '#fff',
    paddingTop: 1,
    paddingLeft: 1,
  },
  disabledButton: {
    opacity: 0.55,
  },
  buttonText: {
    color: '#111',
    fontSize: 15,
    fontWeight: '600',
  },
  actionRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 12,
    marginTop: 13,
  },
  actionButton: {
    width: '43%',
    minHeight: 42,
  },
  statRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 39,
  },
  statLabel: {
    color: '#111',
    fontSize: 14,
  },
  statValueBox: {
    width: '47%',
    minHeight: 34,
    paddingHorizontal: 8,
    justifyContent: 'center',
  },
  statValue: {
    textAlign: 'right',
    color: '#000080',
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  overBudget: {
    color: '#b00020',
  },
  budgetHint: {
    color: '#555',
    fontSize: 11,
    marginTop: 5,
    fontStyle: 'italic',
  },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#000080',
    minHeight: 31,
    paddingHorizontal: 5,
  },
  listHeaderText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  categoryColumn: {
    flex: 1,
    paddingRight: 4,
  },
  amountColumn: {
    width: 84,
    textAlign: 'right',
  },
  percentColumn: {
    width: 48,
    textAlign: 'right',
  },
  removeColumn: {
    width: 25,
  },
  emptyList: {
    height: 62,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#808080',
  },
  emptyText: {
    color: '#666',
    fontSize: 13,
    fontStyle: 'italic',
  },
  expenseRow: {
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    paddingHorizontal: 5,
    borderBottomWidth: 1,
    borderBottomColor: '#d2d2d2',
  },
  expenseText: {
    color: '#111',
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  removeButton: {
    width: 25,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeText: {
    color: '#800000',
    fontSize: 20,
    lineHeight: 22,
  },
  totalRow: {
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#d6d6d6',
    paddingHorizontal: 5,
    borderTopWidth: 1,
    borderTopColor: '#fff',
  },
  totalText: {
    color: '#000080',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  notice: {
    color: '#8b1a1a',
    fontSize: 13,
    marginBottom: 8,
  },
  successNotice: {
    color: '#145214',
  },
  storageError: {
    color: '#8b1a1a',
    fontSize: 12,
    marginBottom: 8,
  },
  footer: {
    color: '#555',
    textAlign: 'center',
    fontSize: 10,
    paddingTop: 2,
    paddingBottom: 5,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
  },
  dialogWindow: {
    width: '100%',
    maxWidth: 390,
    backgroundColor: '#c0c0c0',
    padding: 8,
    borderWidth: 2,
    borderTopColor: '#fff',
    borderLeftColor: '#fff',
    borderRightColor: '#404040',
    borderBottomColor: '#404040',
  },
  fileDialog: {
    maxWidth: 350,
  },
  fileDialogHint: {
    color: '#333',
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 12,
  },
  fileMenuOption: {
    minHeight: 46,
  },
  fileMenuOptionText: {
    width: '100%',
    paddingHorizontal: 10,
    color: '#111',
    fontSize: 14,
    fontWeight: '600',
  },
  destructiveButtonText: {
    color: '#800000',
    fontSize: 14,
    fontWeight: '700',
  },
  fileMenuCancel: {
    minHeight: 38,
    marginTop: 9,
  },
  dialogTitleBar: {
    height: 34,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#000080',
    paddingHorizontal: 8,
    marginBottom: 10,
  },
  dialogTitle: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  dialogClose: {
    color: '#111',
    backgroundColor: '#c0c0c0',
    borderWidth: 1,
    borderTopColor: '#fff',
    borderLeftColor: '#fff',
    borderRightColor: '#404040',
    borderBottomColor: '#404040',
    width: 22,
    height: 22,
    textAlign: 'center',
    textAlignVertical: 'center',
    fontSize: 17,
    fontWeight: '700',
    lineHeight: 19,
  },
  keypadDialog: {
    maxWidth: 330,
  },
  keypadDisplay: {
    minHeight: 58,
    justifyContent: 'center',
    paddingHorizontal: 11,
    marginBottom: 10,
  },
  keypadValue: {
    textAlign: 'right',
    color: '#111',
    fontSize: 28,
    fontVariant: ['tabular-nums'],
  },
  keypadGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  keypadKey: {
    width: '31%',
    height: 51,
  },
  keypadKeyText: {
    color: '#111',
    fontSize: 19,
    fontWeight: '600',
  },
  dialogActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 9,
    marginTop: 12,
  },
  dialogAction: {
    minWidth: 82,
    minHeight: 38,
  },
  destructiveAction: {
    minWidth: 116,
    minHeight: 38,
  },
  modalNotice: {
    color: '#8b1a1a',
    fontSize: 12,
    marginTop: 8,
  },
  categoryDialog: {
    height: '78%',
  },
  searchInput: {
    height: 42,
    backgroundColor: '#fff',
    borderWidth: 2,
    borderTopColor: '#404040',
    borderLeftColor: '#404040',
    borderRightColor: '#fff',
    borderBottomColor: '#fff',
    paddingHorizontal: 9,
    color: '#111',
    fontSize: 15,
    marginBottom: 7,
  },
  categoryOption: {
    minHeight: 43,
    backgroundColor: '#fff',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 11,
    borderBottomWidth: 1,
    borderBottomColor: '#d0d0d0',
  },
  categoryOptionPressed: {
    backgroundColor: '#dce8f8',
  },
  categoryOptionText: {
    color: '#111',
    fontSize: 15,
  },
  categoryChevron: {
    color: '#000080',
    fontSize: 22,
  },
  noCategories: {
    color: '#555',
    textAlign: 'center',
    padding: 20,
  },
  categoryList: {
    flex: 1,
  },
  categoryCancel: {
    minHeight: 39,
    marginTop: 8,
  },
  dateDialog: {
    maxWidth: 360,
  },
  datePicker: {
    alignSelf: 'center',
  },
});
