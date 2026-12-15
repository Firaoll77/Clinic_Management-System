'use client';

import { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { useNavigation } from '@/contexts/NavigationContext';
import { useWorkflow } from '@/contexts/WorkflowContext';
import { apiClient } from '@/lib/api';
import {
  Beaker,
  Clock,
  CheckCircle,
  AlertCircle,
  User,
  ToggleLeft,
  ToggleRight,
  Send
} from 'lucide-react';

interface LabTestResult {
  id: string;
  labTestId: string;
  value: string;
  unit?: string | null;
  referenceRange?: string | null;
  flag?: string | null;
  labTest?: {
    id: string;
    name: string;
    code?: string;
    unit?: string | null;
    referenceRange?: string | null;
  } | null;
}

interface LabAssignment {
  id: string;
  labOrderId: string;
  labTechId: string;
  assignedBy: string;
  assignedAt: string;
  status: string;
  labOrder: {
    id: string;
    patientId: string;
    orderedBy: string;
    status: string;
    orderedAt: string;
    priority: string;
    notes?: string;
    results?: LabTestResult[];
    encounter: {
      id: string;
      visitStatus: string;
      chiefComplaint: string;
      patient: {
        firstName: string;
        lastName: string;
        mrn: string;
        dob: string;
        gender: string;
      };
    };
  };
}

export default function LaboratoristDashboardPage() {
  const { user } = useAuth();
  const { showSuccess, showError, showInfo } = useToast();
  const { activeTab: navTab, setActiveTab: setNavTab } = useNavigation();
  const { currentStep, setCurrentStep, completedSteps, completeStep, canAccessStep, getNextStep, getPreviousStep } = useWorkflow();
  const [assignments, setAssignments] = useState<LabAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [isAvailable, setIsAvailable] = useState(true);
  const [selectedAssignmentForResults, setSelectedAssignmentForResults] = useState<LabAssignment | null>(null);
  const [selectedTestId, setSelectedTestId] = useState<string>('');
  const [submittingResult, setSubmittingResult] = useState(false);

  const [resultForm, setResultForm] = useState({
    value: '',
    unit: '',
    referenceRange: '',
    flag: 'N' as 'N' | 'H' | 'L',
    notes: ''
  });

  // A result row with a real value means that test is done. Empty and legacy
  // "PENDING" values are still outstanding.
  const isResultEntered = (value?: string | null) => {
    if (value === null || value === undefined) return false;
    const normalized = String(value).trim();
    return normalized !== '' && normalized.toUpperCase() !== 'PENDING';
  };

  const fetchAssignments = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const response = await apiClient.get<{ assignments: LabAssignment[] }>('/assignments/lab-tech/my-assignments');
      if (response.data && Array.isArray(response.data.assignments)) {
        setAssignments(response.data.assignments);
      }
    } catch (error) {
      console.error('Failed to fetch lab assignments:', error);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    // Load availability from localStorage
    const savedAvailability = localStorage.getItem('labTechAvailability');
    if (savedAvailability !== null) {
      setIsAvailable(JSON.parse(savedAvailability));
    }
    fetchAssignments();

    // Auto-poll lab technician queue every 10 seconds so new lab orders appear automatically
    const pollInterval = setInterval(() => {
      fetchAssignments(true);
    }, 10000);

    return () => clearInterval(pollInterval);
  }, []);

  const handleToggleAvailability = async () => {
    try {
      const newAvailability = !isAvailable;
      const response = await apiClient.post('/assignments/staff/toggle-availability', {
        isAvailable: newAvailability
      });

      if (response.data) {
        setIsAvailable(newAvailability);
        localStorage.setItem('labTechAvailability', JSON.stringify(newAvailability));
      }
    } catch (error) {
      console.error('Failed to toggle availability:', error);
    }
  };

  const handleAcceptAssignment = async (assignmentId: string) => {
    try {
      await apiClient.post(`/assignments/lab-tech/assignment/${assignmentId}/respond`, {
        action: 'accept'
      });
      fetchAssignments();
    } catch (error) {
      console.error('Failed to accept assignment:', error);
    }
  };

  const handleRejectAssignment = async (assignmentId: string) => {
    try {
      await apiClient.post(`/assignments/lab-tech/assignment/${assignmentId}/respond`, {
        action: 'reject',
        rejectionReason: 'Not available'
      });
      fetchAssignments();
    } catch (error) {
      console.error('Failed to reject assignment:', error);
    }
  };

  const loadTestIntoForm = (test: LabTestResult) => {
    setSelectedTestId(test.labTestId);
    setResultForm({
      value: isResultEntered(test.value) ? test.value : '',
      unit: test.unit || test.labTest?.unit || '',
      referenceRange: test.referenceRange || test.labTest?.referenceRange || '',
      flag: (test.flag === 'H' || test.flag === 'L' ? test.flag : 'N') as 'N' | 'H' | 'L',
      notes: ''
    });
  };

  const handleOpenResultModal = (assignment: LabAssignment) => {
    setSelectedAssignmentForResults(assignment);

    const results = assignment.labOrder.results || [];
    const nextPending = results.find((test) => !isResultEntered(test.value));

    if (nextPending) {
      loadTestIntoForm(nextPending);
    } else {
      setSelectedTestId(results[0]?.labTestId || '');
      setResultForm({
        value: results[0] && isResultEntered(results[0].value) ? results[0].value : '',
        unit: results[0]?.unit || results[0]?.labTest?.unit || '',
        referenceRange: results[0]?.referenceRange || results[0]?.labTest?.referenceRange || '',
        flag: 'N',
        notes: ''
      });
    }
  };

  const handleResultSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAssignmentForResults) return;

    setSubmittingResult(true);
    try {
      const assignment = selectedAssignmentForResults;

      const resultRes = await apiClient.post('/lab/results', {
        labOrderId: assignment.labOrderId,
        labTestId: selectedTestId || undefined,
        value: resultForm.value,
        unit: resultForm.unit,
        referenceRange: resultForm.referenceRange,
        flag: resultForm.flag,
        notes: resultForm.notes
      });

      if (resultRes.error) {
        showError(`Failed to save results: ${resultRes.error}`);
        setSubmittingResult(false);
        return;
      }

      // Only finish the order once every ordered test has a real value. The
      // API rejects a premature completion with the list of missing tests.
      const completeRes = await apiClient.post(`/lab/orders/${assignment.labOrderId}/complete`, {});

      setSelectedAssignmentForResults(null);
      await fetchAssignments();

      if (completeRes.error) {
        showInfo(`Result saved. ${completeRes.error}`);
      } else {
        showSuccess('All lab results complete — sent to the doctor for review');

        // Keep the assignment record in sync (no-op for synthetic ids when the
        // backend already marked it complete).
        await apiClient.post(`/assignments/lab-tech/assignment/${assignment.id}/respond`, {
          action: 'complete'
        });

        completeStep('pending');
        const nextStep = getNextStep('pending');
        if (nextStep) setCurrentStep(nextStep);
      }
    } catch (error) {
      console.error('Error submitting lab result:', error);
      showError('An error occurred while saving lab results');
    } finally {
      setSubmittingResult(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'PENDING': return 'bg-yellow-50 text-yellow-700 border-yellow-200';
      case 'ACCEPTED': return 'bg-blue-50 text-blue-700 border-blue-200';
      case 'COMPLETED': return 'bg-green-50 text-green-700 border-green-200';
      case 'REJECTED': return 'bg-red-50 text-red-700 border-red-200';
      default: return 'bg-gray-50 text-gray-700 border-gray-200';
    }
  };

  const getPriorityColor = (priority: string) => {
    switch (priority) {
      case 'ROUTINE': return 'bg-gray-50 text-gray-700 border-gray-200';
      case 'URGENT': return 'bg-orange-50 text-orange-700 border-orange-200';
      case 'STAT': return 'bg-red-50 text-red-700 border-red-200';
      default: return 'bg-gray-50 text-gray-700 border-gray-200';
    }
  };

  const getEncounterStatusColor = (status: string) => {
    switch (status) {
      case 'TRIAGE': return 'bg-blue-50 text-blue-700 border-blue-200';
      case 'DOCTOR_CONSULT': return 'bg-green-50 text-green-700 border-green-200';
      case 'LAB_PENDING': return 'bg-yellow-50 text-yellow-700 border-yellow-200';
      case 'LAB_RESULTS_READY': return 'bg-purple-50 text-purple-700 border-purple-200';
      case 'DOCTOR_REVIEW': return 'bg-purple-50 text-purple-700 border-purple-200';
      case 'BILLING': return 'bg-orange-50 text-orange-700 border-orange-200';
      default: return 'bg-gray-50 text-gray-700 border-gray-200';
    }
  };

  return (
    <div className="flex-1 overflow-x-auto">
      {currentStep === 'pending' && (
      <>
      <div className="mb-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-base font-bold text-slate-900 tracking-tight">Diagnostic Specimen & Test Orders</h1>
          <p className="text-xs text-slate-500 mt-0.5">Manage doctor orders, pending specimens, and verify results</p>
        </div>
        <button
          onClick={handleToggleAvailability}
          className={`self-start sm:self-auto flex items-center px-3 py-1.5 rounded-lg font-semibold transition-colors border text-xs ${
            isAvailable
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
              : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
          }`}
        >
          {isAvailable ? (
            <>
              <ToggleRight className="h-4 w-4 mr-1.5" />
              Lab Station Active
            </>
          ) : (
            <>
              <ToggleLeft className="h-4 w-4 mr-1.5" />
              Station Inactive
            </>
          )}
        </button>
      </div>

      {loading ? (
        <div className="text-center py-12 text-gray-500 flex flex-col items-center">
          <Clock className="h-6 w-6 animate-spin text-orange-500 mb-2" />
          <span className="text-sm">Loading assignments...</span>
        </div>
      ) : assignments.length === 0 ? (
        <div className="text-center py-12 text-gray-500">
          <Beaker className="h-8 w-8 mx-auto mb-2 text-gray-300" />
          <p className="text-sm">No lab assignments found</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {assignments.map((assignment) => (
            <div key={assignment.id} className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden hover:border-slate-300 transition-colors">
              <div className="p-5 border-b border-slate-100 bg-slate-50/60">
                <div className="flex items-center justify-between mb-2.5">
                  <div className="flex items-center space-x-2">
                    <span className={`px-2.5 py-0.5 rounded-md text-xs font-semibold border ${getStatusColor(assignment.status)}`}>
                      {assignment.status}
                    </span>
                    {assignment.labOrder.priority && (
                      <span className={`px-2.5 py-0.5 rounded-md text-xs font-semibold border ${getPriorityColor(assignment.labOrder.priority)}`}>
                        {assignment.labOrder.priority}
                      </span>
                    )}
                  </div>
                  <span className="text-xs text-slate-500">
                    {new Date(assignment.assignedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  {assignment.labOrder.encounter.patient.firstName} {assignment.labOrder.encounter.patient.lastName}
                </h3>
                <p className="text-sm text-slate-500 font-medium mt-0.5">MRN: {assignment.labOrder.encounter.patient.mrn}</p>
                <div className="mt-2.5 flex items-center space-x-2">
                  <span className={`px-2 py-0.5 rounded text-xs border font-medium ${getEncounterStatusColor(assignment.labOrder.encounter.visitStatus)}`}>
                    {assignment.labOrder.encounter.visitStatus.replace('_', ' ')}
                  </span>
                  <span className="text-xs text-slate-500">
                    {assignment.labOrder.encounter.patient.gender}, {new Date(assignment.labOrder.encounter.patient.dob).toLocaleDateString('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' })}
                  </span>
                </div>
              </div>
              <div className="p-5">
                <div className="space-y-2.5 text-xs sm:text-sm">
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-medium">Lab Order ID:</span>
                    <span className="font-semibold text-slate-900">{assignment.labOrderId.substring(0, 8)}...</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-medium">Order Status:</span>
                    <span className="font-semibold text-slate-900">{assignment.labOrder.status}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 font-medium">Chief Complaint:</span>
                    <p className="font-medium text-slate-900 mt-0.5">{assignment.labOrder.encounter.chiefComplaint}</p>
                  </div>
                  {assignment.labOrder.notes && (
                    <div>
                      <span className="text-slate-500 font-medium">Order Notes:</span>
                      <p className="font-medium text-slate-900 mt-0.5">{assignment.labOrder.notes}</p>
                    </div>
                  )}
                </div>
                {assignment.status === 'PENDING' && (
                  <div className="mt-5 flex space-x-2.5">
                    <button
                      onClick={() => handleAcceptAssignment(assignment.id)}
                      className="flex-1 px-4 py-2.5 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors text-xs sm:text-sm font-semibold shadow-sm"
                    >
                      Accept
                    </button>
                    <button
                      onClick={() => handleRejectAssignment(assignment.id)}
                      className="flex-1 px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg hover:bg-slate-200 transition-colors text-xs sm:text-sm font-semibold border border-slate-200"
                    >
                      Reject
                    </button>
                  </div>
                )}
                {assignment.status === 'ACCEPTED' && (
                  <div className="mt-5">
                    <button
                      onClick={() => handleOpenResultModal(assignment)}
                      className="w-full px-4 py-2.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-xs sm:text-sm font-semibold flex items-center justify-center space-x-2 shadow-sm"
                    >
                      <Beaker className="h-4 w-4" />
                      <span>Enter Results</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Enter Lab Results Modal */}
      {selectedAssignmentForResults && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg max-w-lg w-full p-6 shadow-lg">
            <div className="flex justify-between items-center mb-4 border-b pb-3">
              <div>
                <h3 className="text-base font-semibold text-gray-900">Enter Lab Results</h3>
                <p className="text-xs text-gray-500">
                  Patient: {selectedAssignmentForResults.labOrder.encounter.patient.firstName} {selectedAssignmentForResults.labOrder.encounter.patient.lastName} (MRN: {selectedAssignmentForResults.labOrder.encounter.patient.mrn})
                </p>
              </div>
              <button
                onClick={() => setSelectedAssignmentForResults(null)}
                className="text-gray-400 hover:text-gray-600"
              >
                <Clock className="h-5 w-5" />
              </button>
            </div>

            {/* Ordered tests: pick one to enter or correct its result. */}
            <div className="mb-4">
              {(() => {
                const tests = selectedAssignmentForResults.labOrder.results || [];
                const doneCount = tests.filter((test) => isResultEntered(test.value)).length;

                return (
                  <>
                    <p className="text-xs font-semibold text-gray-700 mb-2">
                      Ordered tests ({doneCount}/{tests.length} complete)
                    </p>
                    {tests.length === 0 ? (
                      <p className="text-xs text-gray-500">
                        No ordered tests recorded for this order. Enter a general result.
                      </p>
                    ) : (
                      <div className="space-y-1.5 max-h-40 overflow-y-auto">
                        {tests.map((test) => {
                          const done = isResultEntered(test.value);
                          const active = test.labTestId === selectedTestId;

                          return (
                            <button
                              key={test.id}
                              type="button"
                              onClick={() => loadTestIntoForm(test)}
                              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg border text-left text-xs transition-colors ${
                                active
                                  ? 'border-orange-400 bg-orange-50'
                                  : 'border-gray-200 hover:bg-gray-50'
                              }`}
                            >
                              <span className="font-medium text-gray-800">
                                {test.labTest?.name || test.labTest?.code || 'Unnamed test'}
                              </span>
                              <span className={done ? 'text-emerald-600 font-semibold' : 'text-amber-600 font-semibold'}>
                                {done ? `Done: ${test.value}` : 'Pending'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>

            <form onSubmit={handleResultSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Result Value *</label>
                <input
                  type="text"
                  required
                  value={resultForm.value}
                  onChange={(e) => setResultForm({ ...resultForm, value: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:outline-none text-sm"
                  placeholder="e.g., 14.2"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Unit</label>
                  <input
                    type="text"
                    value={resultForm.unit}
                    onChange={(e) => setResultForm({ ...resultForm, unit: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:outline-none text-sm"
                    placeholder="e.g., g/dL, mg/dL"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Reference Range</label>
                  <input
                    type="text"
                    value={resultForm.referenceRange}
                    onChange={(e) => setResultForm({ ...resultForm, referenceRange: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:outline-none text-sm"
                    placeholder="e.g., 12.0 - 16.0"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Flag Indicator</label>
                <select
                  value={resultForm.flag}
                  onChange={(e) => setResultForm({ ...resultForm, flag: e.target.value as 'N' | 'H' | 'L' })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:outline-none text-sm"
                >
                  <option value="N">Normal (N)</option>
                  <option value="H">High (H)</option>
                  <option value="L">Low (L)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Technician Notes</label>
                <textarea
                  value={resultForm.notes}
                  onChange={(e) => setResultForm({ ...resultForm, notes: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:outline-none h-20 text-sm"
                  placeholder="Sample observations or notes..."
                />
              </div>

              <div className="flex space-x-3 pt-4 border-t">
                <button
                  type="button"
                  onClick={() => {
                    const prevStep = getPreviousStep('pending');
                    if (prevStep) setCurrentStep(prevStep);
                  }}
                  className="flex-1 px-4 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 transition-colors font-medium text-xs"
                >
                  Back
                </button>
                <button
                  type="submit"
                  disabled={submittingResult}
                  className="flex-1 px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 transition-colors font-medium text-xs flex items-center justify-center space-x-2 disabled:opacity-50"
                >
                  <Beaker className="h-4 w-4" />
                  <span>{submittingResult ? 'Saving...' : 'Save & Continue'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      </>
      )}

      {currentStep !== 'pending' && (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center text-gray-500">
            <p className="text-sm font-medium">{currentStep.charAt(0).toUpperCase() + currentStep.slice(1)} view coming soon</p>
          </div>
        </div>
      )}
    </div>
  );
}

