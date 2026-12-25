(() => {
    function getStudentDisplayLabel(student, appState = window.appState) {
        if (!student) return '';
        const classes = appState?.classes || {};
        const cls = Object.values(classes).find(item =>
            (item.students || []).some(candidate => candidate.id === student.id)
        );
        const form = String(cls?.form || appState?.currentForm || '').toUpperCase();
        const section = String(cls?.section || '').toUpperCase();
        const number = String(student.number ?? '').padStart(2, '0');
        const classLabel = form && section ? `${form}-${section}` : (form || section);
        const studentName = String(student.name ?? '').trim();
        return `${classLabel}${classLabel ? ' ' : ''}${number}${studentName ? ` ${studentName}` : ''}`.trim();
    }

    window.getStudentDisplayLabel = getStudentDisplayLabel;
})();
