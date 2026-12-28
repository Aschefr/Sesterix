import {errorReporter} from './errorReporter';

export const diagnosticsPanel = {
    copyReport(note:string) {return errorReporter.copyReportToClipboard(note, {typed:true});},
    mailReport(note:string) {return errorReporter.mailReport(note, {typed:true});},
    openGitHub(note:string) {return errorReporter.openGitHubIssue(note, {typed:true});},
    refreshPreview(note:string) {return errorReporter.generateMarkdownReport(note, {typed:true});},
    clearLogs() {return errorReporter.clearLogs();},
};
