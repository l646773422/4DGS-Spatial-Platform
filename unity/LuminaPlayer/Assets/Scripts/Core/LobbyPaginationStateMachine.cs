using System;
using System.Collections.Generic;

namespace Lumina.Core
{
    public readonly struct LobbyPageSlice
    {
        public readonly int PageIndex;
        public readonly int PageNumber;
        public readonly int TotalPages;
        public readonly int StartIndex;
        public readonly int Count;
        public readonly int TotalItems;
        public readonly bool CanGoPrev;
        public readonly bool CanGoNext;
        public readonly bool HasMultiplePages;

        public LobbyPageSlice(
            int pageIndex,
            int totalPages,
            int startIndex,
            int count,
            int totalItems)
        {
            PageIndex = pageIndex;
            PageNumber = pageIndex + 1;
            TotalPages = totalPages;
            StartIndex = startIndex;
            Count = count;
            TotalItems = totalItems;
            CanGoPrev = pageIndex > 0;
            CanGoNext = pageIndex + 1 < totalPages;
            HasMultiplePages = totalPages > 1;
        }
    }

    /// <summary>
    /// Pure C# pagination state machine for CinemaLobbyController.
    /// Removes the old 8-show hard cap while preserving the crisp 8-card panoramic 66 deg FOV
    /// per-page layout: page 1 keeps featured default + flagship SpatialSystemEnv hero venues,
    /// and subsequent pages browse the full LAN / repo catalog (28-30+ shows) smoothly.
    /// </summary>
    public sealed class LobbyPaginationStateMachine<T>
    {
        public const int DefaultPageSize = 8;

        private readonly List<T> _orderedItems = new List<T>();

        public int PageSize { get; }
        public int CurrentPageIndex { get; private set; }
        public int CurrentPageNumber => CurrentPageIndex + 1;
        public int TotalItems => _orderedItems.Count;
        public int TotalPages => Math.Max(1, (_orderedItems.Count + PageSize - 1) / PageSize);
        public bool HasMultiplePages => TotalPages > 1;
        public bool CanGoPrevious => CurrentPageIndex > 0;
        public bool CanGoNext => CurrentPageIndex + 1 < TotalPages;
        public IReadOnlyList<T> OrderedItems => _orderedItems;

        public LobbyPaginationStateMachine(int pageSize = DefaultPageSize)
        {
            PageSize = Math.Max(1, pageSize);
        }

        /// <summary>
        /// Replaces the full catalog without truncating at 8. Prioritizes defaultId, then priorityKeys
        /// (e.g. flagship SpatialSystemEnv heroes), then remaining items in original order, deduplicated by idSelector.
        /// Clamps CurrentPageIndex safely if catalog shrinks.
        /// </summary>
        public void SetCatalog(
            IReadOnlyList<T> items,
            Func<T, string> idSelector,
            Func<T, string> stageSelector = null,
            string defaultId = null,
            IReadOnlyList<string> priorityKeys = null,
            bool resetPageToZero = false)
        {
            _orderedItems.Clear();
            if (items != null && items.Count > 0 && idSelector != null)
            {
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                void TryAddByKey(string key)
                {
                    if (string.IsNullOrWhiteSpace(key)) return;
                    for (int i = 0; i < items.Count; i++)
                    {
                        var item = items[i];
                        string id = idSelector(item) ?? "";
                        string stg = stageSelector != null ? (stageSelector(item) ?? "") : "";
                        if ((string.Equals(id, key, StringComparison.OrdinalIgnoreCase) ||
                             string.Equals(stg, key, StringComparison.OrdinalIgnoreCase)) &&
                            seen.Add(id))
                        {
                            _orderedItems.Add(item);
                            return;
                        }
                    }
                }

                TryAddByKey(defaultId);
                if (priorityKeys != null)
                {
                    for (int i = 0; i < priorityKeys.Count; i++)
                        TryAddByKey(priorityKeys[i]);
                }
                for (int i = 0; i < items.Count; i++)
                {
                    string id = idSelector(items[i]) ?? "";
                    if (seen.Add(id))
                        _orderedItems.Add(items[i]);
                }
            }

            if (resetPageToZero)
                CurrentPageIndex = 0;
            else
                CurrentPageIndex = Math.Max(0, Math.Min(TotalPages - 1, CurrentPageIndex));
        }

        public bool NextPage()
        {
            if (!CanGoNext) return false;
            CurrentPageIndex++;
            return true;
        }

        public bool PreviousPage()
        {
            if (!CanGoPrevious) return false;
            CurrentPageIndex--;
            return true;
        }

        public bool GoToPage(int zeroBasedPageIndex)
        {
            int clamped = Math.Max(0, Math.Min(TotalPages - 1, zeroBasedPageIndex));
            if (clamped == CurrentPageIndex) return false;
            CurrentPageIndex = clamped;
            return true;
        }

        public LobbyPageSlice GetCurrentSlice()
        {
            int total = _orderedItems.Count;
            int totalPages = TotalPages;
            int page = Math.Max(0, Math.Min(totalPages - 1, CurrentPageIndex));
            int start = page * PageSize;
            int count = total > start ? Math.Min(PageSize, total - start) : 0;
            return new LobbyPageSlice(page, totalPages, start, count, total);
        }

        public List<T> GetCurrentPageItems()
        {
            LobbyPageSlice slice = GetCurrentSlice();
            var pageItems = new List<T>(slice.Count);
            for (int i = 0; i < slice.Count; i++)
            {
                pageItems.Add(_orderedItems[slice.StartIndex + i]);
            }
            return pageItems;
        }

        public string FormatPageIndicator()
        {
            return $"{CurrentPageNumber} / {TotalPages}";
        }
    }
}
